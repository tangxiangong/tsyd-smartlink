//! 提供本机网络状态、链路能力与系统网络服务。

#[cfg(target_os = "android")]
pub(crate) mod android;
pub(crate) mod capabilities;
pub(crate) mod interfaces;
#[cfg(target_os = "linux")]
pub(crate) mod network_manager;
pub(crate) mod wifi;
