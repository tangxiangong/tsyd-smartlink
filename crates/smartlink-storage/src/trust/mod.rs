//! 设备信任台账及系统凭据库。

use std::path::{Path, PathBuf};

pub mod bluetooth;
pub mod credentials;
pub mod wifi;

fn data_dir() -> Result<PathBuf, String> {
    dirs::data_dir()
        .map(|path| path.join("com.tsydmed.smartlink"))
        .ok_or_else(|| "系统未提供应用数据目录".into())
}

/// All instances and processes mutating a ledger lock the same stable sidecar.
/// The JSON file itself is replaced by rename, so locking its inode would race.
fn with_ledger_lock<T>(
    path: &Path,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建信任记录目录：{e}"))?;
    }
    let mut lock_path = path.as_os_str().to_owned();
    lock_path.push(".lock");
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(Path::new(&lock_path))
        .map_err(|e| format!("无法打开设备信任记录锁文件：{e}"))?;
    lock.lock()
        .map_err(|e| format!("无法锁定设备信任记录：{e}"))?;
    operation()
}
