use nsh_core::{
    prelude::*,
    storage::{QUOTA, Storage},
};

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod webkit;
#[cfg(target_os = "windows")]
mod webview2;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const APP_ID: &str = "com.tsydmed.smartlink";
const IMPORTED: &str = "tsyd-smartlink.tauri-storage-import.v1";
const LOCALE: &str = "tsyd-smartlink.locale";
const LEGACY_LOCALE: &str = "tsyd-smartlink-locale";
const NOTIFICATIONS: &str = "tsyd-smartlink.notification-settings.v1";
const CHECKPOINT_PREFIX: &str = "tsyd-smartlink.log-export.v1:";

#[derive(JsObject)]
pub(crate) struct LegacyStorageEntry {
    pub key: String,
    pub value: String,
}

/// 一次性导入旧桌面应用的偏好设置与未完成的日志导出。
#[module]
pub(crate) struct LegacyStorage;

#[module]
impl LegacyStorage {
    /// 读取旧版应用的持久化记录。已经迁移时返回空值。
    pub(crate) async fn read() -> Result<Option<Vec<LegacyStorageEntry>>, String> {
        if Storage::get_item(IMPORTED).is_some() {
            return Ok(None);
        }
        blocking(read_entries)
            .await
            .map_err(|error| error.to_string())?
            .map(Some)
    }

    /// 将已经验证的旧记录补入 NSH 存储，保留现有记录。
    pub(crate) async fn commit(entries: Vec<LegacyStorageEntry>) -> Result<(), String> {
        if Storage::get_item(IMPORTED).is_some() {
            return Ok(());
        }
        let mut missing = std::collections::BTreeMap::new();
        for LegacyStorageEntry { key, value } in entries {
            if (key == LOCALE || allowed_legacy_key(&key) && key != LEGACY_LOCALE)
                && Storage::get_item(&key).is_none()
            {
                missing.insert(key, value);
            }
        }

        // NSH storage writes run in order. Check quota before copying any entries,
        // so a failed import cannot expose checkpoints that would be imported again.
        let used: usize = Storage::get_all_keys()
            .iter()
            .map(|key| key.len() + Storage::get_item(key).map_or(0, |value| value.len()))
            .sum();
        let added: usize = missing
            .iter()
            .map(|(key, value)| key.len() + value.len())
            .sum();
        if used + added + IMPORTED.len() + 1 > QUOTA {
            return Err("Not enough app storage to import Tauri data".into());
        }
        for (key, value) in missing {
            Storage::set_item(key, value).map_err(|error| error.to_string())?;
        }
        Storage::set_item(IMPORTED, "1").map_err(|error| error.to_string())
    }
}

fn allowed_legacy_key(key: &str) -> bool {
    matches!(key, LEGACY_LOCALE | NOTIFICATIONS) || key.starts_with(CHECKPOINT_PREFIX)
}

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn decode_utf16(bytes: &[u8]) -> Option<String> {
    let (words, remainder) = bytes.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    let words: Vec<_> = words.iter().copied().map(u16::from_le_bytes).collect();
    String::from_utf16(&words).ok()
}

fn read_entries() -> Result<Vec<LegacyStorageEntry>, String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let result = webkit::read();
    #[cfg(target_os = "windows")]
    let result = webview2::read();
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    let result: Result<_, std::io::Error> = Ok(Vec::new());
    result.map_err(|error| error.to_string())
}
