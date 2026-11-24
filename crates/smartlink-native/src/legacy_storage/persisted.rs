use std::{
    collections::BTreeMap,
    fmt::Write as _,
    fs::{self, File, OpenOptions, TryLockError},
    io::ErrorKind,
    path::{Path, PathBuf},
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};

use super::{CHECKPOINT_PREFIX, LOCALE, LegacyStorageEntry, NOTIFICATIONS, PREVIOUS_IMPORT};

const LEGACY_IMPORTED: &str = "tauri-import-complete";
type StoreError = Box<dyn std::error::Error>;

pub(super) fn database_path() -> Result<PathBuf, String> {
    nsh_core::element::data_dir()
        .map(|directory| directory.join("smartlink-desktop-storage.sqlite3"))
        .ok_or_else(|| "App data directory is unavailable".into())
}

fn open(path: &Path) -> Result<Connection, StoreError> {
    if let Some(directory) = path.parent() {
        fs::create_dir_all(directory)?;
    }
    let mut database = Connection::open(path)?;
    database.pragma_update(None, "synchronous", "EXTRA")?;
    if is_initialized(&database)? {
        return Ok(database);
    }

    let transaction = database.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !is_initialized(&transaction)? {
        // NSH 0.6.1 keeps desktop Storage in this JSON file. Read it only at bootstrap.
        let previous = match fs::read(path.with_file_name("storage.json")) {
            Ok(bytes) => serde_json::from_slice::<BTreeMap<String, String>>(&bytes)?,
            Err(error) if error.kind() == ErrorKind::NotFound => BTreeMap::new(),
            Err(error) => return Err(error.into()),
        };
        transaction.execute_batch(
            "CREATE TABLE desktop_storage (key TEXT PRIMARY KEY NOT NULL, value TEXT)",
        )?;
        for (key, value) in &previous {
            if key.starts_with(CHECKPOINT_PREFIX)
                && let Ok(serde_json::Value::Object(mut checkpoint)) = serde_json::from_str(value)
            {
                checkpoint.remove("overwrite");
                let checkpoint = serde_json::to_string(&checkpoint)?;
                transaction.execute(
                    "INSERT INTO desktop_storage VALUES (?1, ?2)",
                    (key, checkpoint),
                )?;
            }
        }
        if previous.contains_key(PREVIOUS_IMPORT) {
            transaction.execute(
                "INSERT INTO desktop_storage VALUES (?1, '1')",
                [LEGACY_IMPORTED],
            )?;
        }
        transaction.pragma_update(None, "user_version", 1)?;
    }
    transaction.commit()?;
    Ok(database)
}

fn is_initialized(database: &Connection) -> Result<bool, StoreError> {
    match database.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))? {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err("Unsupported desktop storage version".into()),
    }
}

fn legacy_imported(database: &Connection) -> Result<bool, StoreError> {
    Ok(database.query_row(
        "SELECT EXISTS (SELECT 1 FROM desktop_storage WHERE key = ?1)",
        [LEGACY_IMPORTED],
        |row| row.get(0),
    )?)
}

pub(super) fn read_imported(path: &Path) -> Result<Option<Vec<LegacyStorageEntry>>, StoreError> {
    let database = open(path)?;
    if !legacy_imported(&database)? {
        return Ok(None);
    }
    Ok(Some(imported_preferences(&database)?))
}

fn imported_preferences(database: &Connection) -> Result<Vec<LegacyStorageEntry>, StoreError> {
    let mut statement =
        database.prepare("SELECT key, value FROM desktop_storage WHERE key IN (?1, ?2)")?;
    Ok(statement
        .query_map((LOCALE, NOTIFICATIONS), read_entry)?
        .collect::<Result<_, _>>()?)
}

pub(super) fn commit_legacy(
    path: &Path,
    entries: BTreeMap<String, String>,
) -> Result<Vec<LegacyStorageEntry>, StoreError> {
    commit_legacy_with_probe(path, entries, || {
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        super::webkit::ensure_closed()?;
        Ok(())
    })
}

fn commit_legacy_with_probe(
    path: &Path,
    entries: BTreeMap<String, String>,
    ensure_closed: impl FnOnce() -> Result<(), StoreError>,
) -> Result<Vec<LegacyStorageEntry>, StoreError> {
    let mut database = open(path)?;
    if legacy_imported(&database)? {
        return imported_preferences(&database);
    }

    let _locks = entries
        .keys()
        .filter(|key| key.starts_with(CHECKPOINT_PREFIX))
        .map(|key| lock_device(path, key))
        .collect::<Result<Vec<_>, _>>()?;
    let transaction = database.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if legacy_imported(&transaction)? {
        return imported_preferences(&transaction);
    }
    ensure_closed()?;

    // A newer export that finished before migration leaves a NULL value to prevent re-import.
    for (key, value) in entries {
        transaction.execute(
            "INSERT OR IGNORE INTO desktop_storage VALUES (?1, ?2)",
            (key, value),
        )?;
    }
    transaction.execute(
        "INSERT INTO desktop_storage VALUES (?1, '1')",
        [LEGACY_IMPORTED],
    )?;
    transaction.execute("DELETE FROM desktop_storage WHERE value IS NULL", [])?;
    let preferences = imported_preferences(&transaction)?;
    transaction.commit()?;
    Ok(preferences)
}

fn read_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<LegacyStorageEntry> {
    Ok(LegacyStorageEntry {
        key: row.get(0)?,
        value: row.get(1)?,
    })
}

pub(super) fn read_checkpoints(path: &Path) -> Result<Vec<LegacyStorageEntry>, StoreError> {
    let database = open(path)?;
    let mut statement = database.prepare(
        "SELECT key, value FROM desktop_storage WHERE key GLOB ?1 AND value IS NOT NULL",
    )?;
    Ok(statement
        .query_map([format!("{CHECKPOINT_PREFIX}*")], read_entry)?
        .collect::<Result<_, _>>()?)
}

fn lock_device(path: &Path, key: &str) -> Result<File, StoreError> {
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
        Ok(()) => Ok(lock),
        Err(TryLockError::WouldBlock) => {
            Err("Another SmartLink process is using this log export".into())
        }
        Err(error) => Err(error.into()),
    }
}

pub(super) fn lock_checkpoint(
    path: &Path,
    key: &str,
) -> Result<(File, Option<String>), StoreError> {
    let lock = lock_device(path, key)?;
    let database = open(path)?;
    let saved = database
        .query_row(
            "SELECT value FROM desktop_storage WHERE key = ?1 AND value IS NOT NULL",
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
    let mut database = open(path)?;
    let transaction = database.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if value.is_none() && legacy_imported(&transaction)? {
        transaction.execute("DELETE FROM desktop_storage WHERE key = ?1", [key])?;
    } else {
        transaction.execute(
            "INSERT INTO desktop_storage VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )?;
    }
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn next_owner_reads_none_after_previous_owner_clears() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("storage.sqlite3");
        let key = format!("{CHECKPOINT_PREFIX}pump-a");
        let old = r#"{"cursor":7}"#;
        let (seed, _) = lock_checkpoint(&db, &key).unwrap();
        write_checkpoint(&db, &key, Some(old)).unwrap();
        drop(seed);

        let (owner, saved) = lock_checkpoint(&db, &key).unwrap();
        assert_eq!(saved.as_deref(), Some(old));
        write_checkpoint(&db, &key, None).unwrap();
        assert!(lock_checkpoint(&db, &key).is_err());
        drop(owner);

        let (_next, saved) = lock_checkpoint(&db, &key).unwrap();
        assert_eq!(saved, None);
    }

    #[test]
    fn first_import_cannot_revive_a_checkpoint_cleared_under_the_device_lock() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("storage.sqlite3");
        let cleared = format!("{CHECKPOINT_PREFIX}pump-a");
        let other = format!("{CHECKPOINT_PREFIX}pump-b");
        let old = r#"{"cursor":7}"#;
        let entries = BTreeMap::from([
            (cleared.clone(), old.to_owned()),
            (other.clone(), old.to_owned()),
        ]);
        let (owner, _) = lock_checkpoint(&db, &cleared).unwrap();
        write_checkpoint(&db, &cleared, None).unwrap();

        let result =
            commit_legacy_with_probe(&db, entries.clone(), || panic!("probe ran before locking"));
        assert!(result.is_err());
        assert!(read_imported(&db).unwrap().is_none());
        assert!(read_checkpoints(&db).unwrap().is_empty());
        drop(owner);

        commit_legacy_with_probe(&db, entries.clone(), || Ok(())).unwrap();
        let rows = read_checkpoints(&db).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((&rows[0].key, rows[0].value.as_str()), (&other, old));

        let (owner, _) = lock_checkpoint(&db, &other).unwrap();
        write_checkpoint(&db, &other, None).unwrap();
        drop(owner);
        commit_legacy_with_probe(&db, entries, || panic!("completed import was probed again"))
            .unwrap();
        assert!(read_checkpoints(&db).unwrap().is_empty());
    }
}
