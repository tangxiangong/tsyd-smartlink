//! 将诊断日志关联到实际参与编译的 NSH 桌面视图后端。

#[cfg(target_os = "linux")]
use nsh_platform_linux::AppView;
#[cfg(target_os = "macos")]
use nsh_platform_macos::AppView;
#[cfg(target_os = "windows")]
use nsh_platform_windows::AppView;

pub(crate) fn view_type() -> &'static str {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    return std::any::type_name::<AppView>();

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    std::env::consts::OS
}
