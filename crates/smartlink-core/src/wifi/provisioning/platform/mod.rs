//! 提供当前系统的 Wi-Fi 切换和恢复操作。

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod ios;
#[cfg(target_os = "android")]
pub(super) use android::*;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "ios")]
pub(super) use ios::{
    platform_cleanup_stale_profiles, platform_current_network_snapshot, platform_forget_softap,
    platform_join_softap, platform_join_softap_prefix, platform_restore_network,
};
#[cfg(target_os = "linux")]
pub(super) use linux::{
    platform_cleanup_stale_profiles, platform_current_network_snapshot, platform_forget_softap,
    platform_join_softap, platform_restore_network,
};
#[cfg(target_os = "macos")]
pub(super) use macos::{
    platform_cleanup_stale_profiles, platform_current_network_snapshot, platform_forget_softap,
    platform_join_softap, platform_restore_network,
};
#[cfg(target_os = "windows")]
pub(super) use windows::{
    platform_cleanup_stale_profiles, platform_current_network_snapshot, platform_forget_softap,
    platform_join_softap, platform_restore_network,
};

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
use super::{NetworkSnapshot, RestoreNetwork};

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
pub(super) fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    Err("当前平台暂不支持读取 WiFi 恢复信息".to_string())
}

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
pub(super) fn platform_join_softap(_ssid: &str, _password: &str) -> Result<Option<String>, String> {
    Err("当前平台暂不支持自动加入设备热点".to_string())
}

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
pub(super) fn platform_restore_network(_restore: &RestoreNetwork) -> Result<(), String> {
    Err("当前平台暂不支持恢复 WiFi 网络".to_string())
}

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
pub(super) fn platform_forget_softap(_restore: &RestoreNetwork) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
pub(super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    Ok(())
}
