use std::{
    fs,
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OpenFlags, types::ValueRef};
use sha2::{Digest, Sha256};

use super::{
    APP_ID, CHECKPOINT_PREFIX, LEGACY_LOCALE, LegacyStorageEntry, NOTIFICATIONS, decode_utf16,
};

type ReadError = Box<dyn std::error::Error>;

#[cfg(target_os = "macos")]
fn storage_paths() -> Option<(Vec<PathBuf>, PathBuf)> {
    let root = dirs::home_dir()?
        .join("Library/WebKit")
        .join(APP_ID)
        .join("WebsiteData");
    let old_general = dirs::cache_dir()?.join(APP_ID).join("WebKit/Storage");
    Some((
        vec![root.join("Default"), old_general],
        root.join("LocalStorage/tauri_localhost_0.localstorage"),
    ))
}

#[cfg(target_os = "linux")]
fn storage_paths() -> Option<(Vec<PathBuf>, PathBuf)> {
    let root = dirs::data_local_dir()?.join(APP_ID);
    Some((
        vec![root.join("storage")],
        root.join("localstorage/tauri_localhost_0.localstorage"),
    ))
}

pub(super) fn read() -> Result<Vec<LegacyStorageEntry>, ReadError> {
    let (general, named) = storage_paths().ok_or("Legacy WebKit data directory is unavailable")?;
    for directory in general {
        if let Some(path) = persistent_origin_database(&directory)?
            && path.try_exists()?
        {
            return read_database(&path);
        }
    }
    if named.try_exists()? {
        return read_database(&named);
    }
    Ok(Vec::new())
}

fn persistent_origin_database(root: &Path) -> Result<Option<PathBuf>, ReadError> {
    let salt = match fs::read(root.join("salt")) {
        Ok(salt) if salt.len() == 8 => salt,
        Ok(_) => return Err("Invalid WebKit storage salt".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    // WebKit partitions storage by the top-frame origin and the frame origin.
    let mut hash = Sha256::new();
    hash.update(b"tauri://localhost");
    hash.update(salt);
    let origin = URL_SAFE_NO_PAD.encode(hash.finalize());
    Ok(Some(
        root.join(&origin)
            .join(&origin)
            .join("LocalStorage/localstorage.sqlite3"),
    ))
}

fn read_database(path: &Path) -> Result<Vec<LegacyStorageEntry>, ReadError> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut statement =
        db.prepare("SELECT key, value FROM ItemTable WHERE key = ?1 OR key = ?2 OR key GLOB ?3")?;
    let mut rows = statement.query((
        LEGACY_LOCALE,
        NOTIFICATIONS,
        format!("{CHECKPOINT_PREFIX}*"),
    ))?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next()? {
        let value = match row.get_ref(1)? {
            ValueRef::Blob(bytes) => decode_utf16(bytes),
            ValueRef::Text(bytes) => std::str::from_utf8(bytes).ok().map(str::to_owned),
            _ => None,
        };
        if let Some(value) = value {
            entries.push(LegacyStorageEntry {
                key: row.get(0)?,
                value,
            });
        }
    }
    Ok(entries)
}
