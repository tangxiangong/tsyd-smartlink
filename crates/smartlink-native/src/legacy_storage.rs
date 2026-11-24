use nsh_core::prelude::*;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod persisted;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod webkit;
#[cfg(target_os = "windows")]
mod webview2;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const APP_ID: &str = "com.tsydmed.smartlink";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const PREVIOUS_IMPORT: &str = "tsyd-smartlink.tauri-storage-import.v1";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const LOCALE: &str = "tsyd-smartlink.locale";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const LEGACY_LOCALE: &str = "tsyd-smartlink-locale";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const NOTIFICATIONS: &str = "tsyd-smartlink.notification-settings.v1";
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
const CHECKPOINT_PREFIX: &str = "tsyd-smartlink.log-export.v1:";

#[derive(JsObject)]
pub(crate) struct LegacyStorageEntry {
    pub key: String,
    pub value: String,
}

/// 持有断点的跨进程操作锁，直到导出完成、暂停或取消。
#[class(interface)]
pub(crate) struct DesktopCheckpointLock {
    file: Option<std::sync::Arc<std::fs::File>>,
    saved: Option<String>,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    path: std::path::PathBuf,
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    key: String,
}

#[class]
impl DesktopCheckpointLock {
    /// 取得加锁时读到的持久化断点。
    pub(crate) fn saved_value(&self) -> Option<String> {
        self.saved.clone()
    }

    /// 持久保存当前断点，或在值为空时清除断点。
    pub(crate) async fn write(this: Instance<Self>, value: Option<String>) -> Result<(), String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            let (path, key, file) = this.with(|lease| {
                let file = lease
                    .file
                    .clone()
                    .ok_or("Log export checkpoint lock is released")?;
                Ok::<_, String>((lease.path.clone(), lease.key.clone(), file))
            })?;
            blocking(move || {
                let _file = file;
                persisted::write_checkpoint(&path, &key, value.as_deref())
                    .map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = (this, value);
            Err("Desktop log export storage is unavailable on mobile".into())
        }
    }

    /// 结束对该设备断点的独占操作。
    pub(crate) fn release(&mut self) {
        self.file = None;
    }
}

/// 桌面日志断点的持久化存储。
#[module]
pub(crate) struct DesktopCheckpoints;

#[module]
impl DesktopCheckpoints {
    /// 读取已经提交的桌面导出断点。
    pub(crate) async fn read() -> Result<Vec<LegacyStorageEntry>, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            let path = persisted::database_path()?;
            blocking(move || persisted::read_checkpoints(&path).map_err(|error| error.to_string()))
                .await
                .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        Ok(Vec::new())
    }

    /// 先取得跨进程锁，再读取此设备的当前断点。
    pub(crate) async fn lock(key: String) -> Result<DesktopCheckpointLock, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            if !key.starts_with(CHECKPOINT_PREFIX) {
                return Err("Invalid log export checkpoint key".into());
            }
            let path = persisted::database_path()?;
            blocking(move || {
                persisted::lock_checkpoint(&path, &key)
                    .map(|(file, saved)| DesktopCheckpointLock {
                        file: Some(std::sync::Arc::new(file)),
                        saved,
                        path,
                        key,
                    })
                    .map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = key;
            Err("Desktop log export storage is unavailable on mobile".into())
        }
    }
}

/// 一次性导入旧桌面应用的偏好设置与未完成的日志导出。
#[module]
pub(crate) struct LegacyStorage;

#[module]
impl LegacyStorage {
    /// 读取已持久提交的旧版偏好。尚未迁移时返回空值。
    pub(crate) async fn read_committed() -> Result<Option<Vec<LegacyStorageEntry>>, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            let path = persisted::database_path()?;
            blocking(move || persisted::read_imported(&path).map_err(|error| error.to_string()))
                .await
                .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        Ok(Some(Vec::new()))
    }

    /// 只读旧桌面应用的存储，不提交迁移标记。
    pub(crate) async fn read() -> Result<Vec<LegacyStorageEntry>, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            blocking(read_entries)
                .await
                .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        Ok(Vec::new())
    }

    /// 在同一次持久提交中写入校验过的记录和完成标记。
    pub(crate) async fn commit(
        entries: Vec<LegacyStorageEntry>,
    ) -> Result<Vec<LegacyStorageEntry>, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            use nsh_core::storage::{QUOTA, Storage};

            let path = persisted::database_path()?;
            let mut missing = std::collections::BTreeMap::new();
            for LegacyStorageEntry { key, value } in entries {
                if key.starts_with(CHECKPOINT_PREFIX)
                    || (matches!(key.as_str(), LOCALE | NOTIFICATIONS)
                        && Storage::get_item(&key).is_none())
                {
                    missing.insert(key, value);
                }
            }
            let size: usize = missing
                .iter()
                .map(|(key, value)| key.len() + value.len())
                .sum();
            if size > QUOTA {
                return Err("Legacy data exceeds the app storage quota".into());
            }
            blocking(move || {
                persisted::commit_legacy(&path, missing).map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())?
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = entries;
            Ok(Vec::new())
        }
    }
}

#[cfg(target_os = "windows")]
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

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
fn read_entries() -> Result<Vec<LegacyStorageEntry>, String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let result = webkit::read();
    #[cfg(target_os = "windows")]
    let result = webview2::read();
    result.map_err(|error| error.to_string())
}
