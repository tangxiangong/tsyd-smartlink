use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const LOG_FILE_NAME: &str = "smartlink-diagnostic.log";
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ARCHIVES: usize = 4;

static LOGGER: OnceLock<DiagnosticLogger> = OnceLock::new();

pub struct DiagnosticLogger {
    directory: PathBuf,
    writer: Mutex<File>,
}

pub fn initialize(directory: PathBuf) -> Result<(), String> {
    fs::create_dir_all(&directory)
        .map_err(|error| format!("create app_log_dir {}: {error}", directory.display()))?;
    rotate_if_needed(&directory)?;
    let path = directory.join(LOG_FILE_NAME);
    let writer = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("open diagnostic log {}: {error}", path.display()))?;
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
        let mut writer = self
            .writer
            .lock()
            .map_err(|error| format!("lock diagnostic log: {error}"))?;
        if writer
            .metadata()
            .map_err(|error| format!("stat diagnostic log: {error}"))?
            .len()
            >= MAX_FILE_BYTES
        {
            writer
                .flush()
                .map_err(|error| format!("flush diagnostic log before rotation: {error}"))?;
            rotate(&self.directory)?;
            *writer = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.directory.join(LOG_FILE_NAME))
                .map_err(|error| format!("reopen diagnostic log after rotation: {error}"))?;
        }
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |duration| duration.as_millis());
        writeln!(
            writer,
            "timestamp_unix_ms={timestamp_ms} level={level} event={event_name} {raw_fields}"
        )
        .and_then(|_| writer.flush())
        .map_err(|error| format!("append diagnostic log: {error}"))
    }
}

pub fn export(destination: &Path) -> Result<usize, String> {
    let logger = LOGGER
        .get()
        .ok_or_else(|| "diagnostic logger is not initialized".to_string())?;
    let mut writer = logger
        .writer
        .lock()
        .map_err(|error| format!("lock diagnostic log for export: {error}"))?;
    writer
        .flush()
        .map_err(|error| format!("flush diagnostic log for export: {error}"))?;
    let mut output = File::create(destination).map_err(|error| {
        format!(
            "create diagnostic export {}: {error}",
            destination.display()
        )
    })?;
    let mut exported_files = 0;
    for index in (1..=MAX_ARCHIVES).rev().map(Some).chain([None]) {
        let source = log_path(&logger.directory, index);
        if !source.exists() {
            continue;
        }
        let mut input = File::open(&source)
            .map_err(|error| format!("open diagnostic source {}: {error}", source.display()))?;
        writeln!(
            output,
            "===== {} =====",
            source.file_name().unwrap_or_default().to_string_lossy()
        )
        .map_err(|error| format!("write diagnostic export header: {error}"))?;
        std::io::copy(&mut input, &mut output)
            .map_err(|error| format!("copy diagnostic source {}: {error}", source.display()))?;
        exported_files += 1;
    }
    output
        .flush()
        .map_err(|error| format!("flush diagnostic export: {error}"))?;
    Ok(exported_files)
}

fn rotate_if_needed(directory: &Path) -> Result<(), String> {
    let path = directory.join(LOG_FILE_NAME);
    if path
        .metadata()
        .is_ok_and(|metadata| metadata.len() >= MAX_FILE_BYTES)
    {
        rotate(directory)?;
    }
    Ok(())
}

fn rotate(directory: &Path) -> Result<(), String> {
    let oldest = log_path(directory, Some(MAX_ARCHIVES));
    if oldest.exists() {
        fs::remove_file(&oldest).map_err(|error| {
            format!("remove oldest diagnostic log {}: {error}", oldest.display())
        })?;
    }
    for index in (1..MAX_ARCHIVES).rev() {
        let source = log_path(directory, Some(index));
        if source.exists() {
            let destination = log_path(directory, Some(index + 1));
            fs::rename(&source, &destination).map_err(|error| {
                format!(
                    "rotate diagnostic log {} -> {}: {error}",
                    source.display(),
                    destination.display()
                )
            })?;
        }
    }
    let current = log_path(directory, None);
    if current.exists() {
        let first = log_path(directory, Some(1));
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

fn log_path(directory: &Path, archive: Option<usize>) -> PathBuf {
    match archive {
        Some(index) => directory.join(format!("{LOG_FILE_NAME}.{index}")),
        None => directory.join(LOG_FILE_NAME),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log_path_uses_bounded_archive_names() {
        assert_eq!(
            log_path(Path::new("logs"), Some(2)),
            Path::new("logs").join("smartlink-diagnostic.log.2")
        );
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
        for index in 0..=MAX_ARCHIVES {
            let path = log_path(&directory, (index != 0).then_some(index));
            let mut file = File::create(path).unwrap();
            writeln!(file, "archive={index}").unwrap();
        }

        rotate(&directory).unwrap();

        assert!(!log_path(&directory, None).exists());
        assert!(!log_path(&directory, Some(MAX_ARCHIVES + 1)).exists());
        assert!(log_path(&directory, Some(MAX_ARCHIVES)).exists());
        fs::remove_dir_all(directory).unwrap();
    }
}
