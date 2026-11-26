//! 后台写入、失败重试、重复事件合并及文件轮转。

use std::{
    collections::{HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

use chrono::Local;
use serde_json::{Value, json};

use super::redaction::{sanitize_text, sanitize_value};
use super::{Command, Context, Health, MAX_TOTAL_BYTES, RETENTION_DAYS, Record};

const LOG_FILE_PREFIX: &str = "smartlink-diagnostic";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVES: usize = 4;
const RETRY_CAPACITY: usize = 256;
const REPEAT_WINDOW: Duration = Duration::from_secs(30);

pub(super) struct Store {
    pub(super) directory: PathBuf,
    pub(super) run_id: String,
    pub(super) marker: Option<(PathBuf, File)>,
}
struct Repeat {
    record: Record,
    since: Instant,
    count: u64,
}

pub(super) fn worker(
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
    pub(super) fn prepare(&mut self) -> Result<Vec<String>, String> {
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
            event: sanitize_text(name),
            context: Context::default(),
            fields: sanitize_value(fields),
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
        // 在跨进程锁内打开文件，让轮转、清理和追加共用同一个活动文件。
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        let original_len = file.metadata().map_err(|e| e.to_string())?.len();
        if let Err(error) = file.write_all(&line) {
            // 部分写入失败时恢复原长度，保证下次重试从完整的 JSON 行边界开始。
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
            // Windows 的 FlushFileBuffers 要求写权限。以写模式打开现有文件以保留内容。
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
        // 优先删除较旧的日期。日期相同时从最旧归档依次清理至活动文件。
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
    pub(super) fn finish(&mut self) -> Result<u64, String> {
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
pub(super) fn log_path(directory: &Path, date: &str, archive: Option<usize>) -> PathBuf {
    let file = format!("{LOG_FILE_PREFIX}-{date}.log");
    directory.join(archive.map_or_else(|| file.clone(), |i| format!("{file}.{i}")))
}

#[cfg(test)]
mod tests {
    use crate::diagnostics::fixtures::{actor, directory, record_at, stop, store};

    use super::*;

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
