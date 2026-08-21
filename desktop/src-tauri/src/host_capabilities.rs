//! 主机自身的链路能力探测：本机有没有蓝牙适配器、有没有 Wi-Fi 适配器。
//!
//! 与 `wifi_onboarding_capabilities` 分开：那条命令带 generation 状态机，
//! 只服务于配网流程；连接页在打开时就要知道该不该置灰蓝牙入口，不应该为此
//! 把配网状态机推进一格。

use futures::future;
use serde::Serialize;
use tokio::time::timeout;

use crate::{network_interfaces, wifi_onboarding};

/// `None` 表示探测超时或失败，与“确定没有适配器”不是一回事：前端据此保持入口
/// 可用，真实操作仍由各自后端返回准确的适配器错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostLinkCapabilitiesDto {
    pub bluetooth_adapter_available: Option<bool>,
    pub wifi_adapter_available: Option<bool>,
}

fn host_link_capabilities_from_probes(
    bluetooth_adapter_available: Option<bool>,
    wifi_adapter_available: Option<bool>,
) -> HostLinkCapabilitiesDto {
    HostLinkCapabilitiesDto {
        bluetooth_adapter_available,
        wifi_adapter_available,
    }
}

#[tauri::command]
pub async fn host_link_capabilities() -> HostLinkCapabilitiesDto {
    let (bluetooth, wifi) = future::join(
        timeout(
            wifi_onboarding::CAPABILITY_PROBE_TIMEOUT,
            wifi_onboarding::bluetooth_adapter_available(),
        ),
        timeout(
            wifi_onboarding::CAPABILITY_PROBE_TIMEOUT,
            tokio::task::spawn_blocking(network_interfaces::wifi_adapter_available),
        ),
    )
    .await;
    host_link_capabilities_from_probes(
        bluetooth.ok(),
        wifi.ok().and_then(Result::ok).and_then(Result::ok),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_probe_that_did_not_finish_stays_unknown_instead_of_unavailable() {
        let capabilities = host_link_capabilities_from_probes(None, None);

        assert_eq!(capabilities.bluetooth_adapter_available, None);
        assert_eq!(capabilities.wifi_adapter_available, None);
    }

    #[test]
    fn a_finished_probe_reports_what_it_found() {
        let capabilities = host_link_capabilities_from_probes(Some(false), Some(true));

        assert_eq!(capabilities.bluetooth_adapter_available, Some(false));
        assert_eq!(capabilities.wifi_adapter_available, Some(true));
    }

    #[test]
    fn serialization_matches_the_frontend_capability_shape() {
        assert_eq!(
            serde_json::to_string(&host_link_capabilities_from_probes(Some(true), None)).unwrap(),
            r#"{"bluetoothAdapterAvailable":true,"wifiAdapterAvailable":null}"#
        );
    }
}
