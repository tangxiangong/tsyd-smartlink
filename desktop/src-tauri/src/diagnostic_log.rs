use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    future::Future,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, LazyLock, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, SyncSender},
    },
    time::{Duration, Instant},
};

const LOG_FILE_PREFIX: &str = "smartlink-diagnostic";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVES: usize = 4;
const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
const RETENTION_DAYS: i64 = 30;
const QUEUE_CAPACITY: usize = 2048;
const RETRY_CAPACITY: usize = 256;
const REPEAT_WINDOW: Duration = Duration::from_secs(30);
const CONTROL_TIMEOUT: Duration = Duration::from_secs(3);
static LOGGER: OnceLock<Logger> = OnceLock::new();

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Context {
    pub operation_id: Option<String>,
    pub session_id: Option<String>,
    pub connection_id: Option<String>,
    pub request_id: Option<u64>,
    pub device_id: Option<String>,
    pub transport: Option<String>,
}
tokio::task_local! { static CONTEXT: Context; }

/// Carries correlation through awaited transport calls; never stores command arguments.
pub async fn operation<T, E: std::fmt::Debug>(
    name: &str,
    context: Option<Context>,
    verbose: bool,
    future: impl Future<Output = Result<T, E>>,
) -> Result<T, E> {
    let mut context = context.unwrap_or_default();
    context
        .operation_id
        .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
    CONTEXT.scope(context, async {
        let started = Instant::now();
        let level = if verbose { "DEBUG" } else { "INFO" };
        record(level, "operation.started", json!({"operation": name}));
        let result = future.await;
        match &result {
            Ok(_) => record(level, "operation.succeeded", json!({"operation": name, "elapsed_ms": started.elapsed().as_millis()})),
            Err(error) => record("ERROR", "operation.failed", json!({"operation": name, "elapsed_ms": started.elapsed().as_millis(), "error": format!("{error:?}")})),
        }
        result
    }).await
}

pub fn operation_sync<T, E: std::fmt::Debug>(
    name: &str,
    context: Option<Context>,
    verbose: bool,
    work: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let mut context = context.unwrap_or_default();
    context
        .operation_id
        .get_or_insert_with(|| uuid::Uuid::new_v4().to_string());
    CONTEXT.sync_scope(context, || {
        let started = Instant::now();
        let level = if verbose { "DEBUG" } else { "INFO" };
        record(level, "operation.started", json!({"operation": name}));
        let result = work();
        match &result {
            Ok(_) => record(level, "operation.succeeded", json!({"operation": name, "elapsed_ms": started.elapsed().as_millis()})),
            Err(error) => record("ERROR", "operation.failed", json!({"operation": name, "elapsed_ms": started.elapsed().as_millis(), "error": format!("{error:?}")})),
        }
        result
    })
}

pub fn current_context() -> Context {
    CONTEXT.try_with(Clone::clone).unwrap_or_default()
}
pub async fn with_context<T>(context: Context, future: impl Future<Output = T>) -> T {
    CONTEXT.scope(context, future).await
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    pub available: bool,
    pub write_failures: u64,
    pub dropped_events: u64,
    pub pending_events: usize,
    pub last_error: Option<String>,
    pub debug_enabled: bool,
}
struct Logger {
    sender: SyncSender<Command>,
    health: Arc<Mutex<Health>>,
    dropped: Arc<AtomicU64>,
    debug_until: Mutex<Option<Instant>>,
    run_id: String,
    started: Instant,
    stopped: AtomicBool,
}
#[derive(Clone, Serialize)]
struct Record {
    schema: u8,
    timestamp_local: String,
    run_id: String,
    pid: u32,
    uptime_ms: u64,
    level: String,
    event: String,
    context: Context,
    fields: Value,
}
enum Command {
    Event(Box<Record>),
    Size(mpsc::Sender<Result<u64, String>>),
    Clear(mpsc::Sender<Result<u64, String>>),
    Flush(mpsc::Sender<Result<u64, String>>),
    Shutdown(mpsc::Sender<Result<u64, String>>),
}
struct Store {
    directory: PathBuf,
    run_id: String,
    marker: Option<(PathBuf, File)>,
}
struct Repeat {
    record: Record,
    since: Instant,
    count: u64,
}

pub fn initialize(directory: PathBuf) -> Result<(), String> {
    let run_id = uuid::Uuid::new_v4().to_string();
    let health = Arc::new(Mutex::new(Health::default()));
    let dropped = Arc::new(AtomicU64::new(0));
    let (sender, receiver) = mpsc::sync_channel(QUEUE_CAPACITY);
    let worker_health = health.clone();
    let worker_dropped = dropped.clone();
    let worker_run_id = run_id.clone();
    std::thread::Builder::new()
        .name("diagnostic-writer".into())
        .spawn(move || {
            worker(
                Store {
                    directory,
                    run_id: worker_run_id,
                    marker: None,
                },
                receiver,
                worker_health,
                worker_dropped,
            );
        })
        .map_err(|e| format!("start diagnostic writer: {e}"))?;
    LOGGER
        .set(Logger {
            sender,
            health,
            dropped,
            debug_until: Mutex::new(None),
            run_id,
            started: Instant::now(),
            stopped: AtomicBool::new(false),
        })
        .map_err(|_| "diagnostic logger already initialized".to_string())?;
    record(
        "INFO",
        "app.started",
        json!({
            "version": env!("CARGO_PKG_VERSION"), "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "build": if cfg!(debug_assertions) { "debug" } else { "release" },
            "retention_days": RETENTION_DAYS, "max_total_bytes": MAX_TOTAL_BYTES,
        }),
    );
    Ok(())
}

pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        record(
            "ERROR",
            "app.panic",
            json!({"error": info.to_string(), "backtrace": std::backtrace::Backtrace::force_capture().to_string()}),
        );
        if std::thread::current().name() != Some("diagnostic-writer") {
            let _ = flush();
        }
        previous(info);
    }));
}

pub fn event(level: &str, name: &str, fields: &str) {
    record(level, name, json!({"detail": fields}));
}
pub fn record(level: &str, name: &str, fields: Value) {
    record_context(level, name, fields, current_context());
}
pub fn record_context(level: &str, name: &str, fields: Value, context: Context) {
    let Some(logger) = LOGGER.get() else {
        eprintln!(
            "[diagnostic][{}] {}",
            sanitize_text(name),
            sanitize_value(fields)
        );
        return;
    };
    if logger.stopped.load(Ordering::Relaxed) || !level_enabled(level, logger.debug_enabled()) {
        return;
    }
    let context: Context = serde_json::from_value(sanitize_value(
        serde_json::to_value(context).unwrap_or_default(),
    ))
    .unwrap_or_default();
    let record = Record {
        schema: 1,
        timestamp_local: Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
        run_id: logger.run_id.clone(),
        pid: std::process::id(),
        uptime_ms: logger.started.elapsed().as_millis() as u64,
        level: level.into(),
        event: sanitize_text(name),
        context,
        fields: sanitize_value(fields),
    };
    logger.enqueue(record);
}
fn level_enabled(level: &str, debug: bool) -> bool {
    matches!(level, "INFO" | "WARN" | "ERROR") || (debug && level == "DEBUG")
}
impl Logger {
    fn enqueue(&self, record: Record) {
        if self
            .sender
            .try_send(Command::Event(Box::new(record)))
            .is_err()
        {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }
    fn debug_enabled(&self) -> bool {
        self.debug_until
            .lock()
            .ok()
            .and_then(|d| *d)
            .is_some_and(|until| until > Instant::now())
    }
    fn control(
        &self,
        make: impl FnOnce(mpsc::Sender<Result<u64, String>>) -> Command,
    ) -> Result<u64, String> {
        let (reply, receive) = mpsc::channel();
        let mut command = make(reply);
        let deadline = Instant::now() + CONTROL_TIMEOUT;
        loop {
            match self.sender.try_send(command) {
                Ok(()) => break,
                Err(mpsc::TrySendError::Full(value)) if Instant::now() < deadline => {
                    command = value;
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return Err("diagnostic writer unavailable or busy".into()),
            }
        }
        receive
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| "diagnostic writer did not respond".to_string())?
    }
}
pub fn health() -> Health {
    match LOGGER.get() {
        Some(logger) => {
            let mut status = logger.health.lock().map(|h| h.clone()).unwrap_or_default();
            status.dropped_events = logger.dropped.load(Ordering::Relaxed);
            status.debug_enabled = logger.debug_enabled();
            status
        }
        None => Health {
            last_error: Some("diagnostic logger not initialized".into()),
            ..Health::default()
        },
    }
}
pub fn set_debug(enabled: bool) -> Result<(), String> {
    let logger = LOGGER.get().ok_or("diagnostic logger not initialized")?;
    *logger
        .debug_until
        .lock()
        .map_err(|_| "diagnostic settings unavailable")? =
        enabled.then(|| Instant::now() + Duration::from_secs(15 * 60));
    record(
        "INFO",
        "logger.debug.changed",
        json!({"enabled": enabled, "expires_in_seconds": if enabled { 900 } else { 0 }}),
    );
    Ok(())
}
pub fn cache_bytes() -> Result<u64, String> {
    LOGGER
        .get()
        .ok_or("diagnostic logger not initialized")?
        .control(Command::Size)
}
pub fn clear_cache() -> Result<u64, String> {
    LOGGER
        .get()
        .ok_or("diagnostic logger not initialized")?
        .control(Command::Clear)
}
pub fn flush() -> Result<(), String> {
    LOGGER
        .get()
        .ok_or("diagnostic logger not initialized")?
        .control(Command::Flush)
        .map(|_| ())
}
pub fn shutdown() {
    if let Some(logger) = LOGGER.get() {
        if logger.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Err(error) = logger.control(Command::Shutdown) {
            eprintln!("[diagnostic] {error}");
        }
    }
}

// Call sites must never pass credentials or payloads. This is a second line of defense
// for error strings from the OS/plugins and for accidental sensitive structured fields.
static SECRET_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
    r#"(?i)((?:pairing[_-]?pin|pin|password|passwd|pwd|psk|secret|token|authorization|密码|配对码)["']?\s*[:=]\s*)(?:Some\()?\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;)}]+)"#
).expect("constant diagnostic redaction expression")
});
fn sanitize_text(text: &str) -> String {
    let redacted = SECRET_TEXT.replace_all(text, "${1}[REDACTED]");
    redacted
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(8192)
        .collect()
}
fn secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase().replace(['_', '-'], "");
    [
        "pin",
        "password",
        "passwd",
        "pwd",
        "psk",
        "secret",
        "token",
        "authorization",
        "payload",
        "rawframe",
    ]
    .iter()
    .any(|name| key == *name || key.ends_with(name))
}
fn sanitize_value(value: Value) -> Value {
    sanitize_value_bounded(value, 0, &mut 16_384)
}
fn sanitize_value_bounded(value: Value, depth: usize, remaining: &mut usize) -> Value {
    if depth > 6 || *remaining == 0 {
        return json!("[TRUNCATED]");
    }
    *remaining = remaining.saturating_sub(1);
    match value {
        Value::String(text) => {
            let text: String = sanitize_text(&text).chars().take(*remaining).collect();
            *remaining = remaining.saturating_sub(text.len());
            Value::String(text)
        }
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .take(32)
                .map(|(key, value)| {
                    let value = if secret_key(&key) {
                        json!("[REDACTED]")
                    } else {
                        sanitize_value_bounded(value, depth + 1, remaining)
                    };
                    (sanitize_text(&key).chars().take(128).collect(), value)
                })
                .collect(),
        ),
        Value::Array(values) => Value::Array(
            values
                .into_iter()
                .take(32)
                .map(|v| sanitize_value_bounded(v, depth + 1, remaining))
                .collect(),
        ),
        value => value,
    }
}

fn worker(
    mut store: Store,
    receiver: mpsc::Receiver<Command>,
    health: Arc<Mutex<Health>>,
    dropped: Arc<AtomicU64>,
) {
    let mut pending = VecDeque::new();
    let mut repeats: HashMap<String, Repeat> = HashMap::new();
    let mut last_maintenance = Instant::now() - Duration::from_secs(60);
    let mut reported_drops = 0;
    loop {
        let command = match receiver.recv_timeout(Duration::from_secs(1)) {
            Ok(command) => Some(command),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        let force = command
            .as_ref()
            .is_some_and(|c| !matches!(c, Command::Event(_)));
        for key in repeats
            .iter()
            .filter(|(_, r)| force || r.since.elapsed() >= REPEAT_WINDOW)
            .map(|(k, _)| k.clone())
            .collect::<Vec<_>>()
        {
            if let Some(mut repeat) = repeats.remove(&key)
                && repeat.count > 0
            {
                let original_event =
                    std::mem::replace(&mut repeat.record.event, "logger.repeated".into());
                repeat.record.timestamp_local =
                    Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false);
                repeat.record.fields = json!({"event": original_event, "suppressed": repeat.count, "original": repeat.record.fields, "window_seconds": 30});
                pending.push_back(repeat.record);
            }
        }
        if let Some(Command::Event(record)) = &command {
            if matches!(record.level.as_str(), "WARN" | "ERROR") {
                let key = format!(
                    "{}|{:?}|{:?}|{:?}|{}",
                    record.event,
                    record.context.session_id,
                    record.context.device_id,
                    record.context.operation_id,
                    record.fields
                );
                if let Some(repeat) = repeats.get_mut(&key) {
                    repeat.count += 1;
                } else {
                    if repeats.len() < 128 {
                        repeats.insert(
                            key,
                            Repeat {
                                record: (**record).clone(),
                                since: Instant::now(),
                                count: 0,
                            },
                        );
                    }
                    pending.push_back((**record).clone());
                }
            } else {
                pending.push_back((**record).clone());
            }
        }
        while pending.len() > RETRY_CAPACITY {
            pending.pop_front();
            dropped.fetch_add(1, Ordering::Relaxed);
        }
        let mut result = store.prepare().and_then(|stale| {
            for old_run in stale {
                store.write_internal(
                    "WARN",
                    "app.previous_run.unclean",
                    json!({"previous_run": old_run}),
                )?;
            }
            let drops = dropped.load(Ordering::Relaxed);
            if drops != reported_drops {
                store.write_internal(
                    "WARN",
                    "logger.events.dropped",
                    json!({"count": drops - reported_drops, "total": drops}),
                )?;
                reported_drops = drops;
            }
            if last_maintenance.elapsed() >= Duration::from_secs(60) {
                store.prune()?;
                last_maintenance = Instant::now();
            }
            while let Some(record) = pending.front() {
                store.write(record)?;
                pending.pop_front();
            }
            Ok(0)
        });
        if let Some(command) = command {
            let reply = match command {
                Command::Size(reply) => {
                    result = result.and_then(|_| store.size());
                    Some(reply)
                }
                Command::Clear(reply) => {
                    result = store.clear().and_then(|bytes| {
                        pending.clear();
                        store.write_internal(
                            "INFO",
                            "logger.cleared",
                            json!({"removed_bytes": bytes}),
                        )?;
                        store.size()
                    });
                    repeats.clear();
                    Some(reply)
                }
                Command::Flush(reply) => {
                    result = result.and_then(|_| store.sync());
                    Some(reply)
                }
                Command::Shutdown(reply) => {
                    result = result
                        .and_then(|_| {
                            store.write_internal(
                                "INFO",
                                "app.stopped",
                                json!({"reason": "normal_exit"}),
                            )
                        })
                        .and_then(|_| store.finish());
                    let _ = reply.send(result);
                    break;
                }
                Command::Event(_) => None,
            };
            if let Some(reply) = reply {
                let _ = reply.send(result.clone());
            }
        }
        let recovered = if let Ok(mut h) = health.lock() {
            let recovered = result.is_ok() && !h.available && h.write_failures > 0;
            if let Err(error) = &result {
                h.write_failures += 1;
                h.last_error = Some(sanitize_text(error));
            } else {
                h.last_error = None;
            }
            h.available = result.is_ok();
            h.pending_events = pending.len();
            recovered.then_some(h.write_failures)
        } else {
            None
        };
        if let Some(count) = recovered {
            let _ =
                store.write_internal("INFO", "logger.recovered", json!({"write_failures": count}));
        }
    }
}

impl Store {
    fn lock(&self) -> Result<File, String> {
        fs::create_dir_all(&self.directory).map_err(|e| e.to_string())?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.directory.join(".smartlink-writer.lock"))
            .map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(std::fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(error) => return Err(format!("lock application logs: {error}")),
            }
        }
    }
    fn prepare(&mut self) -> Result<Vec<String>, String> {
        if self.marker.is_some() {
            return Ok(vec![]);
        }
        let _lock = self.lock()?;
        let mut stale = vec![];
        for entry in fs::read_dir(&self.directory).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.starts_with(".smartlink-run-")
                || !entry.file_type().map_err(|e| e.to_string())?.is_file()
            {
                continue;
            }
            let old = OpenOptions::new()
                .read(true)
                .write(true)
                .open(entry.path())
                .map_err(|e| e.to_string())?;
            if old.try_lock().is_ok() {
                stale.push(name);
                drop(old);
                fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
            }
        }
        let path = self
            .directory
            .join(format!(".smartlink-run-{}", self.run_id));
        let marker = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        marker.lock().map_err(|e| e.to_string())?;
        self.marker = Some((path, marker));
        Ok(stale)
    }
    fn write_internal(&self, level: &str, name: &str, fields: Value) -> Result<u64, String> {
        self.write(&Record {
            schema: 1,
            timestamp_local: Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
            run_id: self.run_id.clone(),
            pid: std::process::id(),
            uptime_ms: 0,
            level: level.into(),
            event: name.into(),
            context: Context::default(),
            fields,
        })?;
        Ok(0)
    }
    fn write(&self, record: &Record) -> Result<(), String> {
        let _lock = self.lock()?;
        let date = record
            .timestamp_local
            .get(..10)
            .ok_or("invalid log timestamp")?;
        let path = log_path(&self.directory, date, None);
        let mut line = serde_json::to_vec(record).map_err(|e| e.to_string())?;
        line.push(b'\n');
        if path
            .metadata()
            .is_ok_and(|m| m.len() + line.len() as u64 > MAX_FILE_BYTES)
        {
            rotate(&self.directory, date)?;
        }
        // Open after taking the cross-process lock so rotation/clear cannot leave stale writers.
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        let original_len = file.metadata().map_err(|e| e.to_string())?.len();
        if let Err(error) = file.write_all(&line) {
            // A partial append must not turn the next retry into a malformed JSON line.
            file.set_len(original_len).map_err(|rollback| {
                format!("append failed: {error}; truncate failed: {rollback}")
            })?;
            return Err(error.to_string());
        }
        if record.level == "ERROR" || record.event == "app.stopped" {
            file.sync_data().map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    fn sync(&self) -> Result<u64, String> {
        let _lock = self.lock()?;
        for (path, _) in log_files(&self.directory)? {
            // Windows requires write access for FlushFileBuffers; preserve existing contents.
            OpenOptions::new()
                .write(true)
                .open(path)
                .and_then(|file| file.sync_all())
                .map_err(|e| e.to_string())?;
        }
        Ok(0)
    }
    fn size(&self) -> Result<u64, String> {
        let _lock = self.lock()?;
        Ok(log_files(&self.directory)?
            .iter()
            .map(|(_, size)| size)
            .sum())
    }
    fn clear(&self) -> Result<u64, String> {
        let _lock = self.lock()?;
        let mut removed = 0;
        for (path, size) in log_files(&self.directory)? {
            fs::remove_file(path).map_err(|e| e.to_string())?;
            removed += size;
        }
        Ok(removed)
    }
    fn prune(&self) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut files = log_files(&self.directory)?;
        // Old dates first; for a date, delete .4 before .1 before the active file.
        files.sort_by(|(a, _), (b, _)| {
            let a = a.file_name().unwrap_or_default().to_string_lossy();
            let b = b.file_name().unwrap_or_default().to_string_lossy();
            a.get(..30).cmp(&b.get(..30)).then_with(|| b.cmp(&a))
        });
        let mut total: u64 = files.iter().map(|(_, size)| size).sum();
        let cutoff =
            (Local::now().date_naive() - chrono::Duration::days(RETENTION_DAYS)).to_string();
        let today = log_path(
            &self.directory,
            &Local::now().format("%Y-%m-%d").to_string(),
            None,
        );
        for (path, size) in files {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            let old = name
                .strip_prefix("smartlink-diagnostic-")
                .and_then(|s| s.get(..10))
                .is_some_and(|d| d < cutoff.as_str());
            if path != today && (old || total > MAX_TOTAL_BYTES) {
                fs::remove_file(&path).map_err(|e| e.to_string())?;
                total = total.saturating_sub(size);
            }
        }
        Ok(())
    }
    fn finish(&mut self) -> Result<u64, String> {
        let _lock = self.lock()?;
        if let Some((path, marker)) = self.marker.take() {
            drop(marker);
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        Ok(0)
    }
}
fn is_log_file_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("smartlink-diagnostic-") else {
        return false;
    };
    let Some((date, suffix)) = rest.split_once(".log") else {
        return false;
    };
    date.len() == 10
        && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok()
        && (suffix.is_empty() || (1..=MAX_ARCHIVES).any(|i| suffix == format!(".{i}")))
}
fn log_files(directory: &Path) -> Result<Vec<(PathBuf, u64)>, String> {
    let mut files = vec![];
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_name().to_str().is_some_and(is_log_file_name) {
            let metadata = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
            if metadata.is_file() {
                files.push((entry.path(), metadata.len()));
            }
        }
    }
    Ok(files)
}
fn rotate(directory: &Path, date: &str) -> Result<(), String> {
    let oldest = log_path(directory, date, Some(MAX_ARCHIVES));
    if oldest.exists() {
        fs::remove_file(oldest).map_err(|e| e.to_string())?;
    }
    for index in (1..MAX_ARCHIVES).rev() {
        let source = log_path(directory, date, Some(index));
        if source.exists() {
            fs::rename(source, log_path(directory, date, Some(index + 1)))
                .map_err(|e| e.to_string())?;
        }
    }
    let current = log_path(directory, date, None);
    if current.exists() {
        fs::rename(current, log_path(directory, date, Some(1))).map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn log_path(directory: &Path, date: &str, archive: Option<usize>) -> PathBuf {
    let file = format!("{LOG_FILE_PREFIX}-{date}.log");
    directory.join(archive.map_or_else(|| file.clone(), |i| format!("{file}.{i}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> PathBuf {
        std::env::temp_dir().join(format!("smartlink-log-test-{}", uuid::Uuid::new_v4()))
    }
    fn store(directory: &Path) -> Store {
        Store {
            directory: directory.into(),
            run_id: uuid::Uuid::new_v4().to_string(),
            marker: None,
        }
    }
    fn record_at(date: &str, event: &str) -> Record {
        Record {
            schema: 1,
            timestamp_local: format!("{date}T10:00:00.000+08:00"),
            run_id: "test-run".into(),
            pid: 1,
            uptime_ms: 5,
            level: "INFO".into(),
            event: event.into(),
            context: Context::default(),
            fields: json!({"message": "中文\nnext line"}),
        }
    }
    fn actor(directory: &Path) -> (Logger, std::thread::JoinHandle<()>) {
        let health = Arc::new(Mutex::new(Health::default()));
        let dropped = Arc::new(AtomicU64::new(0));
        let (sender, receiver) = mpsc::sync_channel(QUEUE_CAPACITY);
        let actor_store = store(directory);
        let actor_health = health.clone();
        let actor_dropped = dropped.clone();
        let handle =
            std::thread::spawn(move || worker(actor_store, receiver, actor_health, actor_dropped));
        (
            Logger {
                sender,
                health,
                dropped,
                debug_until: Mutex::new(None),
                run_id: "test".into(),
                started: Instant::now(),
                stopped: AtomicBool::new(false),
            },
            handle,
        )
    }
    fn stop(logger: Logger, handle: std::thread::JoinHandle<()>, directory: &Path) {
        logger.control(Command::Shutdown).unwrap();
        handle.join().unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn structured_lines_roundtrip_multiline_and_local_time_across_dates() {
        let dir = directory();
        let store = store(&dir);
        for date in ["2026-09-27", "2026-09-28"] {
            store.write(&record_at(date, "test.event")).unwrap();
            let text = fs::read_to_string(log_path(&dir, date, None)).unwrap();
            assert_eq!(text.lines().count(), 1);
            let value: Value = serde_json::from_str(&text).unwrap();
            assert_eq!(value["fields"]["message"], "中文\nnext line");
            assert!(
                chrono::DateTime::parse_from_rfc3339(value["timestamp_local"].as_str().unwrap())
                    .is_ok()
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn sync_preserves_active_and_archived_logs() {
        let dir = directory();
        let store = store(&dir);
        let date = "2026-09-28";
        store.write(&record_at(date, "before.rotation")).unwrap();
        rotate(&dir, date).unwrap();
        store.write(&record_at(date, "after.rotation")).unwrap();
        let active = log_path(&dir, date, None);
        let archived = log_path(&dir, date, Some(1));
        let active_before = fs::read(&active).unwrap();
        let archived_before = fs::read(&archived).unwrap();

        store.sync().unwrap();

        assert_eq!(fs::read(active).unwrap(), active_before);
        assert_eq!(fs::read(archived).unwrap(), archived_before);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn live_rotation_keeps_four_archives_and_writes_new_active_file() {
        let dir = directory();
        let store = store(&dir);
        for _ in 0..7 {
            store.write(&record_at("2026-09-28", "before")).unwrap();
            OpenOptions::new()
                .write(true)
                .open(log_path(&dir, "2026-09-28", None))
                .unwrap()
                .set_len(MAX_FILE_BYTES)
                .unwrap();
            store.write(&record_at("2026-09-28", "after")).unwrap();
        }
        assert_eq!(log_files(&dir).unwrap().len(), 5);
        assert!(
            fs::read_to_string(log_path(&dir, "2026-09-28", None))
                .unwrap()
                .contains("after")
        );
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn retention_removes_old_dates_and_caps_total_without_touching_exports() {
        let dir = directory();
        let store = store(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("export.csv"), "keep").unwrap();
        fs::write(log_path(&dir, "2020-01-01", None), "old").unwrap();
        let today = Local::now().date_naive();
        for days in 1..=12 {
            let date = (today - chrono::Duration::days(days)).to_string();
            File::create(log_path(&dir, &date, None))
                .unwrap()
                .set_len(10 * 1024 * 1024)
                .unwrap();
        }
        store.prune().unwrap();
        assert!(!log_path(&dir, "2020-01-01", None).exists());
        assert!(store.size().unwrap() <= MAX_TOTAL_BYTES);
        assert_eq!(fs::read_to_string(dir.join("export.csv")).unwrap(), "keep");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn clear_keeps_unrelated_files_and_records_its_own_action() {
        let dir = directory();
        let (logger, handle) = actor(&dir);
        let today = Local::now().date_naive().to_string();
        logger
            .sender
            .send(Command::Event(Box::new(record_at(&today, "before.clear"))))
            .unwrap();
        logger.control(Command::Flush).unwrap();
        fs::write(dir.join("export.csv"), "keep").unwrap();
        let size = logger.control(Command::Clear).unwrap();
        assert!(size > 0);
        let text = fs::read_to_string(log_path(&dir, &today, None)).unwrap();
        assert!(text.contains("logger.cleared") && !text.contains("before.clear"));
        assert!(dir.join("export.csv").exists());
        stop(logger, handle, &dir);
    }
    #[cfg(unix)]
    #[test]
    fn listing_and_clearing_never_follow_symbolic_links() {
        let dir = directory();
        let store = store(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("export.txt");
        fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, log_path(&dir, "2020-01-01", None)).unwrap();
        assert_eq!(store.size().unwrap(), 0);
        store.clear().unwrap();
        assert_eq!(fs::read_to_string(target).unwrap(), "keep");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn credentials_redact_in_nested_fields_and_quoted_error_text() {
        let value = sanitize_value(
            json!({"pairingPin": "123456", "nested": [{"targetPassword": "s e c r e t"}], "error": "pin=123456 password=\"secret words\" token: abc", "count": 42}),
        );
        let text = value.to_string();
        for secret in ["123456", "s e c r e t", "secret words", "abc"] {
            assert!(!text.contains(secret), "{text}");
        }
        assert_eq!(value["count"], 42);
    }
    #[test]
    fn debug_filter_expires_and_errors_are_always_enabled() {
        let dir = directory();
        let (logger, handle) = actor(&dir);
        assert!(!level_enabled("DEBUG", logger.debug_enabled()));
        *logger.debug_until.lock().unwrap() = Some(Instant::now() + Duration::from_secs(60));
        assert!(level_enabled("DEBUG", logger.debug_enabled()));
        *logger.debug_until.lock().unwrap() = Some(Instant::now() - Duration::from_secs(1));
        assert!(!level_enabled("DEBUG", logger.debug_enabled()));
        assert!(level_enabled("ERROR", false));
        stop(logger, handle, &dir);
    }
    #[test]
    fn writer_recovers_after_filesystem_failure_and_preserves_queued_event() {
        let dir = directory();
        fs::write(&dir, "blocked").unwrap();
        let (logger, handle) = actor(&dir);
        let today = Local::now().date_naive().to_string();
        logger
            .sender
            .send(Command::Event(Box::new(record_at(&today, "must.survive"))))
            .unwrap();
        assert!(logger.control(Command::Flush).is_err());
        fs::remove_file(&dir).unwrap();
        logger.control(Command::Flush).unwrap();
        assert!(
            fs::read_to_string(log_path(&dir, &today, None))
                .unwrap()
                .contains("must.survive")
        );
        stop(logger, handle, &dir);
    }
    #[test]
    fn repeated_errors_are_summarized_before_flush() {
        let dir = directory();
        let (logger, handle) = actor(&dir);
        let today = Local::now().date_naive().to_string();
        let mut record = record_at(&today, "test.failure");
        record.level = "ERROR".into();
        for _ in 0..5 {
            logger
                .sender
                .send(Command::Event(Box::new(record.clone())))
                .unwrap();
        }
        logger.control(Command::Flush).unwrap();
        let records: Vec<Value> = fs::read_to_string(log_path(&dir, &today, None))
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(
            records
                .iter()
                .filter(|v| v["event"] == "test.failure")
                .count(),
            1
        );
        assert_eq!(
            records
                .iter()
                .find(|v| v["event"] == "logger.repeated")
                .unwrap()["fields"]["suppressed"],
            4
        );
        stop(logger, handle, &dir);
    }
    #[test]
    fn unclean_marker_is_detected_but_live_instance_is_not() {
        let dir = directory();
        let mut first = store(&dir);
        assert!(first.prepare().unwrap().is_empty());
        let mut second = store(&dir);
        assert!(second.prepare().unwrap().is_empty());
        let first_id = first.run_id.clone();
        drop(first);
        let mut third = store(&dir);
        let stale = third.prepare().unwrap();
        assert_eq!(stale, vec![format!(".smartlink-run-{first_id}")]);
        second.finish().unwrap();
        third.finish().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn operation_context_isolated_between_concurrent_devices() {
        tauri::async_runtime::block_on(async {
            let (a, b) = futures::join!(
                with_context(
                    Context {
                        device_id: Some("a".into()),
                        ..Context::default()
                    },
                    async {
                        tokio::task::yield_now().await;
                        current_context().device_id
                    }
                ),
                with_context(
                    Context {
                        device_id: Some("b".into()),
                        ..Context::default()
                    },
                    async {
                        tokio::task::yield_now().await;
                        current_context().device_id
                    }
                )
            );
            assert_eq!(a.as_deref(), Some("a"));
            assert_eq!(b.as_deref(), Some("b"));
            assert!(current_context().device_id.is_none());
        });
    }
    #[test]
    fn bounded_queue_reports_overflow_without_blocking_producer() {
        let (sender, _receiver) = mpsc::sync_channel(1);
        let logger = Logger {
            sender,
            health: Arc::new(Mutex::new(Health::default())),
            dropped: Arc::new(AtomicU64::new(0)),
            debug_until: Mutex::new(None),
            run_id: "test".into(),
            started: Instant::now(),
            stopped: AtomicBool::new(false),
        };
        let event = record_at("2026-09-28", "test");
        logger.enqueue(event.clone());
        logger.enqueue(event);
        assert_eq!(logger.dropped.load(Ordering::Relaxed), 1);
    }
    #[test]
    fn panic_child() {
        let Some(directory) = std::env::var_os("SMARTLINK_LOG_PANIC_TEST_DIR") else {
            return;
        };
        initialize(PathBuf::from(directory)).unwrap();
        install_panic_hook();
        panic!("synthetic diagnostic panic");
    }

    #[test]
    fn panic_is_persisted_before_the_process_exits() {
        let dir = directory();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "diagnostic_log::tests::panic_child",
                "--nocapture",
            ])
            .env("SMARTLINK_LOG_PANIC_TEST_DIR", &dir)
            .output()
            .unwrap();
        assert!(!output.status.success());
        let today = Local::now().date_naive().to_string();
        let text = fs::read_to_string(log_path(&dir, &today, None)).unwrap();
        let records: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let panic = records
            .iter()
            .find(|record| record["event"] == "app.panic")
            .unwrap();
        assert!(
            panic["fields"]["error"]
                .as_str()
                .unwrap()
                .contains("synthetic diagnostic panic")
        );
        assert!(
            panic["fields"]["backtrace"]
                .as_str()
                .is_some_and(|stack| !stack.is_empty())
        );
        let mut next = store(&dir);
        assert_eq!(next.prepare().unwrap().len(), 1);
        next.finish().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn independent_writers_and_clear_leave_only_complete_lines() {
        let dir = directory();
        fs::create_dir_all(&dir).unwrap();
        let a = store(&dir);
        let b = store(&dir);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..30 {
                    a.write(&record_at("2026-09-28", "writer.a")).unwrap();
                }
            });
            scope.spawn(|| {
                for _ in 0..30 {
                    b.clear().unwrap();
                    b.write(&record_at("2026-09-28", "writer.b")).unwrap();
                }
            });
        });
        let text = fs::read_to_string(log_path(&dir, "2026-09-28", None)).unwrap();
        assert!(!text.is_empty());
        for line in text.lines() {
            let _: Value = serde_json::from_str(line).unwrap();
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
