//! 设备信任台账及系统凭据库。

use std::path::PathBuf;

pub mod bluetooth;
pub mod credentials;
pub mod wifi;

fn data_dir() -> Result<PathBuf, String> {
    dirs::data_dir()
        .map(|path| path.join("com.tsydmed.smartlink"))
        .ok_or_else(|| "系统未提供应用数据目录".into())
}
