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

impl DiagnosticLogger {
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
}
