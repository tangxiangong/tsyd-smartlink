use std::{
    fmt::Write as _,
    fs::{self, File, OpenOptions, TryLockError},
    path::{Path, PathBuf},
};

use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};

use super::CheckpointEntry;

type StoreError = Box<dyn std::error::Error>;

pub(super) fn database_path() -> Result<PathBuf, String> {
    nsh_core::element::data_dir()
        .map(|directory| directory.join("log-export-checkpoints.sqlite3"))
        .ok_or_else(|| "App data directory is unavailable".into())
}

fn open(path: &Path) -> Result<Connection, StoreError> {
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)?;
    }
    let database = Connection::open(path)?;
    database.pragma_update(None, "synchronous", "EXTRA")?;
    database.execute_batch("CREATE TABLE IF NOT EXISTS checkpoints (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)")?;
    Ok(database)
}

pub(super) fn read_checkpoints(path: &Path) -> Result<Vec<CheckpointEntry>, StoreError> {
    let database = open(path)?;
    let mut statement = database.prepare("SELECT key, value FROM checkpoints")?;
    let rows = statement.query_map([], |row| {
        Ok(CheckpointEntry {
            key: row.get(0)?,
            value: row.get(1)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub(super) fn lock_checkpoint(
    path: &Path,
    key: &str,
) -> Result<(File, Option<String>), StoreError> {
    let directory = path.with_file_name("log-export-locks");
    fs::create_dir_all(&directory)?;
    let hash = Sha256::digest(key.as_bytes());
    let mut name = String::with_capacity(hash.len() * 2 + 5);
    for byte in hash {
        write!(name, "{byte:02x}")?;
    }
    name.push_str(".lock");
    // Keep the lock file in place so both processes always lock the same file.
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join(name))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            return Err("Another SmartLink process is using this log export".into());
        }
        Err(error) => return Err(error.into()),
    }
    let database = open(path)?;
    let saved = database
        .query_row(
            "SELECT value FROM checkpoints WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .optional()?;
    Ok((lock, saved))
}

pub(super) fn write_checkpoint(
    path: &Path,
    key: &str,
    value: Option<&str>,
) -> Result<(), StoreError> {
    let database = open(path)?;
    match value {
        Some(value) => database.execute(
            "INSERT INTO checkpoints VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )?,
        None => database.execute("DELETE FROM checkpoints WHERE key = ?1", [key])?,
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_owner_reads_none_after_previous_owner_clears() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("checkpoints.sqlite3");
        let key = "pump-a";
        let old = r#"{"cursor":7}"#;
        let (seed, _) = lock_checkpoint(&db, key).unwrap();
        write_checkpoint(&db, key, Some(old)).unwrap();
        drop(seed);

        let (owner, saved) = lock_checkpoint(&db, key).unwrap();
        assert_eq!(saved.as_deref(), Some(old));
        write_checkpoint(&db, key, None).unwrap();
        assert!(lock_checkpoint(&db, key).is_err());
        drop(owner);

        let (_next, saved) = lock_checkpoint(&db, key).unwrap();
        assert_eq!(saved, None);
    }
}
