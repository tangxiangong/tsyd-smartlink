//! 将 Rust 设备服务接入 NSH。耗时操作交给后台线程，保持界面可响应。

use std::{fs, io, path::Path, sync::Arc};

#[cfg(not(any(target_os = "ios", target_os = "android")))]
use nsh_core::file_dialog::{FileFilter, SaveDialog};
use nsh_core::{
    JsonValue,
    element::{background, blocking},
    prelude::*,
};
use serde_json::json;
use smartlink_core::client::{self, Client};

/// TSX 持有的设备服务实例。协议、凭据及连接生命周期由 Rust 管理。
#[class]
pub struct SmartLink {
    client: Arc<Client>,
}

#[class]
impl SmartLink {
    /// 当前二进制链接的 NSH 桌面视图类型，供启动诊断记录使用。
    pub fn platform_view(&self) -> String {
        crate::platform::view_type().into()
    }

    /// 用应用提供的品牌和版本信息打开 macOS 系统关于面板。
    pub fn show_macos_about(name: String, version: String, contact: String) -> bool {
        #[cfg(target_os = "macos")]
        {
            crate::platform::show_macos_about(name, version, contact);
            true
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (name, version, contact);
            false
        }
    }

    /// Windows 11 22H2 起支持 NSH 使用的整窗 Mica 接口。
    pub fn supports_window_mica() -> bool {
        crate::platform::supports_window_mica()
    }

    /// 创建本次运行的设备服务和事件队列。
    pub fn new() -> Self {
        Self {
            client: Arc::new(Client::new()),
        }
    }

    /// 初始化本地日志，清理上次退出遗留的临时网络配置。
    pub async fn initialize(this: Instance<Self>) -> Result<(), String> {
        let client = this.with(|bridge| Arc::clone(&bridge.client));
        crate::platform::prepare()?;
        background(async move { client.initialize().await })
            .await
            .map_err(|error| error.to_string())?
    }

    /// 在退出前恢复配网前的 Wi-Fi，并将日志落盘。
    pub async fn shutdown(this: Instance<Self>) -> Result<(), String> {
        let client = this.with(|bridge| Arc::clone(&bridge.client));
        background(async move { client.shutdown().await })
            .await
            .map_err(|error| error.to_string())?
    }

    /// 执行设备命令并保留业务错误的结构。
    pub async fn invoke(
        this: Instance<Self>,
        command: String,
        args: JsonValue,
    ) -> Result<JsonValue, String> {
        crate::platform::prepare()?;
        let client = this.with(|bridge| Arc::clone(&bridge.client));
        background(async move {
            match client.invoke(&command, args).await {
                Ok(value) => json!({ "ok": true, "value": value }),
                Err(error) => json!({ "ok": false, "error": error }),
            }
        })
        .await
        .map_err(|error| error.to_string())
    }

    /// 批量接收连接状态、遥测或日志导出进度。
    pub async fn events(this: Instance<Self>) -> Result<JsonValue, String> {
        let client = this.with(|bridge| Arc::clone(&bridge.client));
        background(async move { serde_json::to_value(client.events().await) })
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())
    }

    /// 桌面端由系统保存对话框选择日志导出路径；手机端写入应用文稿目录，完成后经系统分享发出。
    pub async fn save_log_file(name: String, extension: String) -> Result<Option<String>, String> {
        if !matches!(extension.as_str(), "csv" | "txt" | "xlsx") {
            return Err("Unsupported log export format".into());
        }
        #[cfg(any(target_os = "ios", target_os = "android"))]
        return blocking(move || mobile_export_path(&name, &extension))
            .await
            .map_err(|error| error.to_string())?
            .map(Some);
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            let dialog = SaveDialog::new().file_name(name).filter(FileFilter::new(
                extension.to_ascii_uppercase(),
                [extension.as_str()],
            ));
            pick_save_path(dialog)
                .await?
                .map(|path| {
                    let path = if path.extension().is_none() {
                        path.with_extension(extension)
                    } else {
                        path
                    };
                    path.into_os_string()
                        .into_string()
                        .map_err(|_| "The selected file name is not valid Unicode".into())
                })
                .transpose()
        }
    }
    /// 解析导出路径及其父目录的别名，用同一标识阻止并发导出覆盖同一文件。
    pub async fn log_export_path_key(path: String) -> Result<String, String> {
        blocking(move || export_path_key(Path::new(&path)))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())
    }

    /// 由系统文件管理器打开诊断日志目录。
    pub async fn open_diagnostics() -> Result<(), String> {
        let directory = background(async {
            let directory = client::diagnostic_directory()?;
            std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
            Ok::<_, String>(directory)
        })
        .await
        .map_err(|error| error.to_string())??;
        open_path(directory).await
    }

    /// NSH 写入独立的应用运行日志，记录界面的未捕获异常和 Promise 拒绝。
    pub fn has_runtime_log() -> bool {
        nsh_core::log_file::path().is_some_and(Path::is_file)
    }

    /// 用系统默认应用打开 NSH 运行日志。
    pub async fn open_runtime_log() -> Result<(), String> {
        let path = nsh_core::log_file::path().ok_or("Application runtime log is unavailable")?;
        open_path(path.to_owned()).await
    }
}

impl Default for SmartLink {
    fn default() -> Self {
        Self::new()
    }
}

/// iOS 写入“文件”App 可见的文稿目录；Android 写入应用私有目录，由分享面板交给其他应用。
#[cfg(any(target_os = "ios", target_os = "android"))]
fn mobile_export_path(name: &str, extension: &str) -> Result<String, String> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME").ok_or("系统未提供应用目录")?);
    let directory = if cfg!(target_os = "ios") {
        home.join("Documents")
    } else {
        home.join("exports")
    };
    fs::create_dir_all(&directory).map_err(|error| format!("创建导出目录失败：{error}"))?;
    let file = Path::new(name);
    let stem = file
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.is_empty())
        .unwrap_or("SmartLink");
    let mut path = directory.join(format!("{stem}.{extension}"));
    let mut copy = 1;
    while path.exists() {
        copy += 1;
        path = directory.join(format!("{stem} ({copy}).{extension}"));
    }
    path.into_os_string()
        .into_string()
        .map_err(|_| "导出文件名不是有效 Unicode".into())
}

fn export_path_key(path: &Path) -> io::Result<String> {
    let resolved = match fs::canonicalize(path) {
        Ok(resolved) => resolved,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            match fs::symlink_metadata(path) {
                // 路径已存在却无法解析时不能把它当作新文件。例如，链接的目标已经移走。
                Ok(_) => fs::canonicalize(path)?,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    let name = path.file_name().ok_or_else(|| {
                        io::Error::new(io::ErrorKind::InvalidInput, "缺少导出文件名")
                    })?;
                    let parent = path
                        .parent()
                        .filter(|parent| !parent.as_os_str().is_empty())
                        .unwrap_or_else(|| Path::new("."));
                    fs::canonicalize(parent)?.join(name)
                }
                Err(error) => return Err(error),
            }
        }
        Err(error) => return Err(error),
    };
    let key = resolved.into_os_string().into_string().map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "导出文件的实际路径不是有效 Unicode",
        )
    })?;
    // macOS 和 Windows 默认卷不区分大小写。只归一标识，写入仍使用用户所选路径。
    Ok(if cfg!(any(target_os = "macos", target_os = "windows")) {
        key.to_lowercase()
    } else {
        key
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_path_uses_the_same_key_through_a_parent_alias() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        for file in ["Cargo.toml", "smartlink-export-not-created.csv"] {
            assert_eq!(
                export_path_key(&root.join(file)).unwrap(),
                export_path_key(&root.join("src/..").join(file)).unwrap(),
            );
        }
    }
}
