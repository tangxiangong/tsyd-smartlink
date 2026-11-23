use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::windows::fs::OpenOptionsExt,
    path::Path,
    rc::Rc,
};

use rusty_leveldb::{DB, LdbIterator, MemEnv, Options, env::Env};

use super::{APP_ID, LegacyStorageEntry, allowed_legacy_key, decode_utf16};

const ORIGIN_PREFIX: &[u8] = b"_http://tauri.localhost\0";

pub(super) fn read() -> Result<Vec<LegacyStorageEntry>, Box<dyn std::error::Error>> {
    let directory = dirs::data_local_dir()
        .ok_or("Legacy WebView2 data directory is unavailable")?
        .join(APP_ID)
        .join("EBWebView/Default/Local Storage/leveldb");
    if !directory.join("CURRENT").try_exists()? {
        return Ok(Vec::new());
    }

    let snapshot = Path::new("<smartlink-local-storage>");
    let env = MemEnv::new();
    copy_database(&directory, snapshot, &env)?;
    let options = Options {
        env: Rc::new(Box::new(env)),
        create_if_missing: false,
        paranoid_checks: true,
        ..Options::default()
    };
    let mut db = DB::open(snapshot, options)?;
    let mut iter = db.new_iter()?;
    let mut entries = Vec::new();
    iter.seek(ORIGIN_PREFIX);
    while let Some((key, value)) = iter.current() {
        let Some(key) = key.strip_prefix(ORIGIN_PREFIX) else {
            break;
        };
        if let Some(key) = decode_string(key)
            && allowed_legacy_key(&key)
            && let Some(value) = decode_string(&value)
        {
            entries.push(LegacyStorageEntry { key, value });
        }
        if !iter.advance() {
            break;
        }
    }
    Ok(entries)
}

fn copy_database(
    directory: &Path,
    snapshot: &Path,
    env: &MemEnv,
) -> Result<(), Box<dyn std::error::Error>> {
    // Opening the lock file exclusively also defers import if Tauri is still running.
    let _lock = OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(directory.join("LOCK"))?;
    let mut remaining = 64 * 1024 * 1024;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        if !entry.file_type()?.is_file() || !database_file(&name.to_string_lossy()) {
            continue;
        }
        let mut source = File::open(entry.path())?.take(remaining + 1);
        let mut target = env.open_writable_file(&snapshot.join(name))?;
        let copied = io::copy(&mut source, &mut target)?;
        remaining = remaining
            .checked_sub(copied)
            .ok_or("Legacy localStorage snapshot exceeds 64 MiB")?;
    }
    Ok(())
}

fn database_file(name: &str) -> bool {
    name == "CURRENT"
        || name.starts_with("MANIFEST-")
        || name.rsplit_once('.').is_some_and(|(stem, ext)| {
            !stem.is_empty()
                && stem.bytes().all(|byte| byte.is_ascii_digit())
                && matches!(ext, "log" | "ldb" | "sst")
        })
}

fn decode_string(bytes: &[u8]) -> Option<String> {
    match bytes.split_first() {
        Some((&0, bytes)) => decode_utf16(bytes),
        Some((&1, bytes)) => Some(bytes.iter().copied().map(char::from).collect()),
        _ => None,
    }
}
