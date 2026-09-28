use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use chrono::{DateTime, Local};

const LOG_FILE_PREFIX: &str = "smartlink-diagnostic";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVES: usize = 4;

static LOGGER: OnceLock<DiagnosticLogger> = OnceLock::new();

pub struct DiagnosticLogger {
    directory: PathBuf,
    writer: Mutex<DailyLogFile>,
}

struct DailyLogFile {
    date: String,
    writer: File,
}

pub fn initialize(directory: PathBuf) -> Result<(), String> {
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create app_log_dir {}: {error}", directory.display()))?;
    let now = Local::now();
    let date = log_date(&now);
    rotate_if_needed(&directory, &date)?;
    let writer = open_log_file(&directory, &date)?;
    LOGGER
        .set(DiagnosticLogger {
            directory,
            writer: Mutex::new(writer),
        })
        .map_err(|_| "diagnostic logger is already initialized".to_string())?;
    event("INFO", "app.started", "persistent_logger=ready");
    Ok(())
}

pub fn event(level: &str, event_name: &str, raw_fields: &str) {
    let Some(logger) = LOGGER.get() else {
        eprintln!("[diagnostic][{level}][{event_name}] {raw_fields}");
        return;
    };
    if let Err(error) = logger.write(level, event_name, raw_fields) {
        eprintln!("[diagnostic][logger.write_failed] {error}");
    }
}

pub fn cache_bytes() -> Result<u64, String> {
    LOGGER
        .get()
        .ok_or_else(|| "diagnostic logger is not initialized".to_string())?
        .cache_bytes()
}

pub fn clear_cache() -> Result<u64, String> {
    LOGGER
        .get()
        .ok_or_else(|| "diagnostic logger is not initialized".to_string())?
        .clear_cache()
}

// Only this logger's dated files and bounded rotation archives belong to the cache.
fn is_log_file_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(&format!("{LOG_FILE_PREFIX}-")) else {
        return false;
    };
    let Some((date, suffix)) = rest.split_once(".log") else {
        return false;
    };
    date.len() == 10
        && chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").is_ok()
        && (suffix.is_empty() || (1..=MAX_ARCHIVES).any(|index| suffix == format!(".{index}")))
}

fn log_files(directory: &Path) -> Result<Vec<(PathBuf, u64)>, String> {
    let mut files = Vec::new();
    for entry in
        fs::read_dir(directory).map_err(|error| format!("list diagnostic logs: {error}"))?
    {
        let entry = entry.map_err(|error| format!("read diagnostic log entry: {error}"))?;
        if !entry.file_name().to_str().is_some_and(is_log_file_name) {
            continue;
        }
        // Do not follow links or recurse into directories in the app log directory.
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|error| format!("stat diagnostic log: {error}"))?;
        if metadata.is_file() {
            files.push((entry.path(), metadata.len()));
        }
    }
    Ok(files)
}

impl DiagnosticLogger {
    fn cache_bytes(&self) -> Result<u64, String> {
        let _log = self
            .writer
            .lock()
            .map_err(|error| format!("lock diagnostic log: {error}"))?;
        Ok(log_files(&self.directory)?
            .iter()
            .map(|(_, bytes)| bytes)
            .sum())
    }

    fn clear_cache(&self) -> Result<u64, String> {
        let log = self
            .writer
            .lock()
            .map_err(|error| format!("lock diagnostic log: {error}"))?;
        let current = log_path(&self.directory, &log.date, None);
        for (path, _) in log_files(&self.directory)? {
            if path == current {
                // Keep the open writer valid on Windows as well as Unix.
                log.writer
                    .set_len(0)
                    .map_err(|error| format!("truncate diagnostic log: {error}"))?;
            } else {
                fs::remove_file(&path)
                    .map_err(|error| format!("remove diagnostic log: {error}"))?;
            }
        }
        Ok(log_files(&self.directory)?
            .iter()
            .map(|(_, bytes)| bytes)
            .sum())
    }

    fn write(&self, level: &str, event_name: &str, raw_fields: &str) -> Result<(), String> {
        let now = Local::now();
        let date = log_date(&now);
        let mut log = self
            .writer
            .lock()
            .map_err(|error| format!("lock diagnostic log: {error}"))?;
        if log.date != date {
            rotate_if_needed(&self.directory, &date)?;
            *log = open_log_file(&self.directory, &date)?;
        }
        if log
            .writer
            .metadata()
            .map_err(|error| format!("stat diagnostic log: {error}"))?
            .len()
            >= MAX_FILE_BYTES
        {
            log.writer
                .flush()
                .map_err(|error| format!("flush diagnostic log before rotation: {error}"))?;
            rotate(&self.directory, &date)?;
            *log = open_log_file(&self.directory, &date)?;
        }
        let timestamp = local_timestamp(&now);
        writeln!(
            log.writer,
            "timestamp_local={timestamp} level={level} event={event_name} {raw_fields}"
        )
        .and_then(|_| log.writer.flush())
        .map_err(|error| format!("append diagnostic log: {error}"))
    }
}

fn open_log_file(directory: &Path, date: &str) -> Result<DailyLogFile, String> {
    let path = log_path(directory, date, None);
    let writer = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("open diagnostic log {}: {error}", path.display()))?;
    Ok(DailyLogFile {
        date: date.to_string(),
        writer,
    })
}

fn log_date(now: &DateTime<Local>) -> String {
    now.format("%Y-%m-%d").to_string()
}

fn local_timestamp(now: &DateTime<Local>) -> String {
    now.format("%Y-%m-%dT%H:%M:%S%.3f%:z").to_string()
}

fn rotate_if_needed(directory: &Path, date: &str) -> Result<(), String> {
    let path = log_path(directory, date, None);
    if path
        .metadata()
        .is_ok_and(|metadata| metadata.len() >= MAX_FILE_BYTES)
    {
        rotate(directory, date)?;
    }
    Ok(())
}

fn rotate(directory: &Path, date: &str) -> Result<(), String> {
    let oldest = log_path(directory, date, Some(MAX_ARCHIVES));
    if oldest.exists() {
        fs::remove_file(&oldest).map_err(|error| {
            format!("remove oldest diagnostic log {}: {error}", oldest.display())
        })?;
    }
    for index in (1..MAX_ARCHIVES).rev() {
        let source = log_path(directory, date, Some(index));
        if source.exists() {
            let destination = log_path(directory, date, Some(index + 1));
            fs::rename(&source, &destination).map_err(|error| {
                format!(
                    "rotate diagnostic log {} -> {}: {error}",
                    source.display(),
                    destination.display()
                )
            })?;
        }
    }
    let current = log_path(directory, date, None);
    if current.exists() {
        let first = log_path(directory, date, Some(1));
        fs::rename(&current, &first).map_err(|error| {
            format!(
                "rotate diagnostic log {} -> {}: {error}",
                current.display(),
                first.display()
            )
        })?;
    }
    Ok(())
}

fn log_path(directory: &Path, date: &str, archive: Option<usize>) -> PathBuf {
    let file_name = format!("{LOG_FILE_PREFIX}-{date}.log");
    match archive {
        Some(index) => directory.join(format!("{file_name}.{index}")),
        None => directory.join(file_name),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn log_path_uses_date_and_bounded_archive_names() {
        assert_eq!(
            log_path(Path::new("logs"), "2026-09-17", Some(2)),
            Path::new("logs").join("smartlink-diagnostic-2026-09-17.log.2")
        );
    }

    #[test]
    fn local_timestamp_is_rfc3339_with_an_offset() {
        let timestamp = local_timestamp(&Local::now());

        assert!(chrono::DateTime::parse_from_rfc3339(&timestamp).is_ok());
    }

    #[test]
    fn rotate_keeps_only_the_configured_archive_count() {
        let directory = std::env::temp_dir().join(format!(
            "smartlink-diagnostic-rotation-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |duration| duration.as_nanos())
        ));
        fs::create_dir_all(&directory).unwrap();
        let date = "2026-09-17";
        for index in 0..=MAX_ARCHIVES {
            let path = log_path(&directory, date, (index != 0).then_some(index));
            let mut file = File::create(path).unwrap();
            writeln!(file, "archive={index}").unwrap();
        }

        rotate(&directory, date).unwrap();

        assert!(!log_path(&directory, date, None).exists());
        assert!(!log_path(&directory, date, Some(MAX_ARCHIVES + 1)).exists());
        assert!(log_path(&directory, date, Some(MAX_ARCHIVES)).exists());
        fs::remove_dir_all(directory).unwrap();
    }

    fn test_logger(label: &str) -> (PathBuf, DiagnosticLogger) {
        let directory = std::env::temp_dir().join(format!(
            "smartlink-cache-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        let writer = open_log_file(&directory, &log_date(&Local::now())).unwrap();
        let logger = DiagnosticLogger {
            directory: directory.clone(),
            writer: Mutex::new(writer),
        };
        (directory, logger)
    }

    #[test]
    fn cache_counts_only_owned_logs_and_clear_preserves_writer_and_unrelated_files() {
        let (directory, logger) = test_logger("clear");
        logger.write("INFO", "before.clear", "test=true").unwrap();
        let active_size = logger.cache_bytes().unwrap();
        fs::write(log_path(&directory, "2020-01-01", None), b"old").unwrap();
        fs::write(log_path(&directory, "2020-01-01", Some(1)), b"archive").unwrap();
        let unrelated = directory.join("device-export.csv");
        fs::write(&unrelated, b"keep").unwrap();
        let invalid_date = directory.join("smartlink-diagnostic-2020-99-99.log");
        fs::write(&invalid_date, b"keep").unwrap();
        let nested = directory.join("smartlink-diagnostic-2020-02-01.log");
        fs::create_dir(&nested).unwrap();
        fs::write(nested.join("keep.txt"), b"keep").unwrap();
        assert_eq!(logger.cache_bytes().unwrap(), active_size + 10);
        assert_eq!(logger.clear_cache().unwrap(), 0);
        assert_eq!(fs::read(&unrelated).unwrap(), b"keep");
        assert!(invalid_date.exists() && nested.join("keep.txt").exists());
        assert!(!log_path(&directory, "2020-01-01", None).exists());
        logger.write("INFO", "after.clear", "test=true").unwrap();
        let text =
            fs::read_to_string(log_path(&directory, &log_date(&Local::now()), None)).unwrap();
        assert!(text.contains("after.clear") && !text.contains("before.clear"));
        assert_eq!(logger.cache_bytes().unwrap(), text.len() as u64);
        drop(logger);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn cache_clear_serializes_with_concurrent_writes() {
        let (directory, logger) = test_logger("concurrent");
        std::thread::scope(|scope| {
            scope.spawn(|| {
                for _ in 0..32 {
                    logger.write("INFO", "concurrent", "").unwrap();
                }
            });
            scope.spawn(|| {
                for _ in 0..16 {
                    logger.clear_cache().unwrap();
                }
            });
        });
        logger.write("INFO", "final", "").unwrap();
        assert!(logger.cache_bytes().unwrap() > 0);
        drop(logger);
        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cache_skips_symbolic_links() {
        let (directory, logger) = test_logger("symlink");
        let target = directory.join("unrelated.txt");
        fs::write(&target, b"keep").unwrap();
        let link = log_path(&directory, "2020-01-01", None);
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert_eq!(logger.cache_bytes().unwrap(), 0);
        logger.clear_cache().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        drop(logger);
        fs::remove_dir_all(directory).unwrap();
    }
}
