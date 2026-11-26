//! 诊断日志的公共接口、任务上下文和事件入口。

mod redaction;
mod writer;

use std::{
    future::Future,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, SyncSender},
    },
    time::{Duration, Instant},
};

use chrono::Local;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use self::{
    redaction::{sanitize_text, sanitize_value},
    writer::{Store, worker},
};

const MAX_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
const RETENTION_DAYS: i64 = 30;
const QUEUE_CAPACITY: usize = 2048;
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

/// 在异步设备调用间传递关联标识。日志仅记录操作元数据和执行结果。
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

#[cfg(test)]
mod fixtures {
    use std::{fs, path::Path};

    use super::*;

    pub(super) fn directory() -> PathBuf {
        std::env::temp_dir().join(format!("smartlink-log-test-{}", uuid::Uuid::new_v4()))
    }
    pub(super) fn store(directory: &Path) -> Store {
        Store {
            directory: directory.into(),
            run_id: uuid::Uuid::new_v4().to_string(),
            marker: None,
        }
    }
    pub(super) fn record_at(date: &str, event: &str) -> Record {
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
    pub(super) fn actor(directory: &Path) -> (Logger, std::thread::JoinHandle<()>) {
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
    pub(super) fn stop(logger: Logger, handle: std::thread::JoinHandle<()>, directory: &Path) {
        logger.control(Command::Shutdown).unwrap();
        handle.join().unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::fixtures::{actor, directory, record_at, stop, store};
    use super::writer::log_path;
    use super::*;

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
    fn operation_context_isolated_between_concurrent_devices() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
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
            .args(["--exact", "diagnostics::tests::panic_child", "--nocapture"])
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
}
