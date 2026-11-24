use nsh_core::prelude::*;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod storage;

#[derive(JsObject)]
pub(crate) struct CheckpointEntry {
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
                storage::write_checkpoint(&path, &key, value.as_deref())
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
    pub(crate) async fn read() -> Result<Vec<CheckpointEntry>, String> {
        #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
        {
            let path = storage::database_path()?;
            blocking(move || storage::read_checkpoints(&path).map_err(|error| error.to_string()))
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
            let path = storage::database_path()?;
            blocking(move || {
                storage::lock_checkpoint(&path, &key)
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
