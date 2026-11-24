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
    ensure_closed()?;
    let entries = read_stores()?;
    ensure_closed()?;
    Ok(entries)
}

pub(super) fn ensure_closed() -> Result<(), ReadError> {
    if another_app_is_running()? {
        return Err("Close the previous SmartLink app before importing WebKit data".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn another_app_is_running() -> Result<bool, ReadError> {
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;

    // The Tauri and NSH bundles share an identifier. Exclude this process.
    let applications =
        NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(APP_ID));
    Ok((0..applications.count()).any(|index| {
        let app = applications.objectAtIndex(index);
        app.processIdentifier() != std::process::id() as i32 && !app.isTerminated()
    }))
}

#[cfg(target_os = "linux")]
fn another_app_is_running() -> Result<bool, ReadError> {
    use std::io::ErrorKind::{NotFound, PermissionDenied};
    use std::os::unix::fs::MetadataExt;

    // deb, rpm and AppImage all launch the Tauri Cargo binary under this name.
    const LEGACY_BINARY: &str = "tsyd-smartlink-desktop";
    let uid = fs::metadata("/proc/self")?.uid();
    for entry in fs::read_dir("/proc")? {
        let entry = entry?;
        if !entry
            .file_name()
            .as_encoded_bytes()
            .iter()
            .all(u8::is_ascii_digit)
        {
            continue;
        }
        match entry.metadata() {
            Ok(metadata) if metadata.uid() == uid => {}
            Ok(_) => continue,
            Err(error) if matches!(error.kind(), NotFound | PermissionDenied) => continue,
            Err(error) => return Err(error.into()),
        }
        match fs::read_link(entry.path().join("exe")) {
            Ok(exe)
                if exe.file_name().is_some_and(|name| {
                    name == LEGACY_BINARY || name == "tsyd-smartlink-desktop (deleted)"
                }) =>
            {
                return Ok(true);
            }
            Ok(_) => {}
            Err(error) if error.kind() == NotFound => {}
            Err(error) if error.kind() == PermissionDenied => {
                // Linux truncates comm to 15 bytes when the executable cannot be opened.
                match fs::read(entry.path().join("comm")) {
                    Ok(name)
                        if name.strip_suffix(b"\n") == Some(&LEGACY_BINARY.as_bytes()[..15]) =>
                    {
                        return Ok(true);
                    }
                    Ok(_) => {}
                    Err(error) if error.kind() == NotFound => {}
                    Err(error) => return Err(error.into()),
                }
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(false)
}

fn read_stores() -> Result<Vec<LegacyStorageEntry>, ReadError> {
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
