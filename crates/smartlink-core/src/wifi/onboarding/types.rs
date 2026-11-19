//! 定义配网请求、结果、状态和错误的序列化结构。

use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WifiOnboardingMethod {
    Ble,
    Softap,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WifiOnboardingPhase {
    Preparing,
    WaitingForUserInput,
    Provisioning,
    WaitingForDeviceNetwork,
    WaitingForNetworkRestore,
    ConnectingTelemetry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WifiOnboardingUnavailableReasonCode {
    BluetoothAdapterUnavailable,
    WifiAdapterUnavailable,
    NetworkManagerUnavailable,
    SoftApRouteConflict,
    /// 手机系统不允许应用自动加入并离开设备热点。
    PlatformUnsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WifiOnboardingErrorCode {
    CancelFailed,
    InterfaceUnavailable,
    DeviceNotReceived,
    PairingPinInvalid,
    PairingPinLocked,
    WifiCredentialsRejected,
    HostWifiCredentialsUnavailable,
    TargetWifiBandUnsupported,
    TargetWifiNotFound,
    DeviceWifiScanFailed,
    WifiAuthenticationFailed,
    WifiAssociationFailed,
    WifiDhcpFailed,
    WifiSecurityUnsupported,
    WifiModuleUnavailable,
    WifiModeUnsupported,
    WifiProvisionSuperseded,
    WifiModuleError,
    SoftApJoinFailed,
    WlanAccessDenied,
    BroadcastReplyBlocked,
    DeviceNetworkUnreachable,
    NetworkRestoreFailed,
    MethodUnavailable,
    OperationBusy,
    TimedOut,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WifiOnboardingErrorField {
    Method,
    TargetSsid,
    TargetPassword,
    SoftApDevice,
    Interface,
    Timeout,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingErrorDto {
    pub code: WifiOnboardingErrorCode,
    pub field: Option<WifiOnboardingErrorField>,
    pub retryable: bool,
}

impl WifiOnboardingErrorDto {
    pub fn new(
        code: WifiOnboardingErrorCode,
        field: Option<WifiOnboardingErrorField>,
        retryable: bool,
    ) -> Self {
        Self {
            code,
            field,
            retryable,
        }
    }

    pub fn internal() -> Self {
        Self::new(WifiOnboardingErrorCode::Internal, None, true)
    }

    pub fn cancelled() -> Self {
        Self::new(WifiOnboardingErrorCode::CancelFailed, None, true)
    }
}

pub(crate) fn device_wifi_provision_error(error_code: u16) -> WifiOnboardingErrorDto {
    let (code, field, retryable) = match error_code {
        45 => (
            WifiOnboardingErrorCode::WifiAuthenticationFailed,
            Some(WifiOnboardingErrorField::TargetPassword),
            true,
        ),
        64 => (WifiOnboardingErrorCode::WifiModuleUnavailable, None, true),
        65 => (WifiOnboardingErrorCode::WifiModeUnsupported, None, false),
        66 | 0x0106 => (
            WifiOnboardingErrorCode::WifiAssociationFailed,
            Some(WifiOnboardingErrorField::TargetPassword),
            true,
        ),
        67 => (WifiOnboardingErrorCode::WifiDhcpFailed, None, true),
        68 => (
            WifiOnboardingErrorCode::WifiSecurityUnsupported,
            Some(WifiOnboardingErrorField::TargetSsid),
            false,
        ),
        69 => (
            WifiOnboardingErrorCode::TargetWifiNotFound,
            Some(WifiOnboardingErrorField::TargetSsid),
            true,
        ),
        70 => (
            WifiOnboardingErrorCode::DeviceWifiScanFailed,
            Some(WifiOnboardingErrorField::TargetSsid),
            true,
        ),
        0x0107 => (WifiOnboardingErrorCode::WifiProvisionSuperseded, None, true),
        _ => (WifiOnboardingErrorCode::WifiModuleError, None, true),
    };
    WifiOnboardingErrorDto::new(code, field, retryable)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingGenerationRequest {
    pub generation: u64,
}

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum WifiOnboardingStartRequest {
    Ble {
        generation: u64,
        peripheral_id: String,
        advertised_name: String,
        /// 手机端无法读取系统 Wi-Fi 凭据，由用户输入目标网络；桌面端留空，自动读取。
        target_ssid: Option<String>,
        target_password: Option<String>,
    },
    Softap {
        generation: u64,
        soft_ap_ssid: String,
        pairing_pin: String,
        /// 同 Ble：手机端由用户输入的目标网络凭据。
        target_ssid: Option<String>,
        target_password: Option<String>,
    },
}

impl WifiOnboardingStartRequest {
    pub fn generation(&self) -> u64 {
        match self {
            Self::Ble { generation, .. } | Self::Softap { generation, .. } => *generation,
        }
    }

    pub fn method(&self) -> WifiOnboardingMethod {
        match self {
            Self::Ble { .. } => WifiOnboardingMethod::Ble,
            Self::Softap { .. } => WifiOnboardingMethod::Softap,
        }
    }
}

fn zeroize_option(value: &mut Option<String>) {
    if let Some(value) = value.as_mut() {
        value.zeroize();
    }
}

impl Drop for WifiOnboardingStartRequest {
    fn drop(&mut self) {
        match self {
            Self::Ble {
                peripheral_id,
                advertised_name,
                target_ssid,
                target_password,
                ..
            } => {
                peripheral_id.zeroize();
                advertised_name.zeroize();
                zeroize_option(target_ssid);
                zeroize_option(target_password);
            }
            Self::Softap {
                soft_ap_ssid,
                pairing_pin,
                target_ssid,
                target_password,
                ..
            } => {
                soft_ap_ssid.zeroize();
                pairing_pin.zeroize();
                zeroize_option(target_ssid);
                zeroize_option(target_password);
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WifiOnboardingNetworkRecovery {
    NotRequired,
    Restored,
    #[expect(dead_code, reason = "序列化接口保留手动恢复网络状态")]
    ManualRequired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingEndpointDto {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingStartResultDto {
    pub generation: u64,
    pub method: WifiOnboardingMethod,
    pub endpoint: WifiOnboardingEndpointDto,
    pub device_session_id: Option<u32>,
    pub advertised_name: String,
    pub source_peripheral_id: Option<String>,
    pub network_recovery: WifiOnboardingNetworkRecovery,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingMethodCapabilityDto {
    pub available: bool,
    pub reason_code: Option<WifiOnboardingUnavailableReasonCode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingMethodsDto {
    pub ble: WifiOnboardingMethodCapabilityDto,
    pub softap: WifiOnboardingMethodCapabilityDto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiOnboardingCapabilitiesDto {
    pub generation: u64,
    pub bluetooth_adapter_available: bool,
    pub wifi_adapter_available: bool,
    pub current_wifi_ssid: Option<String>,
    pub methods: WifiOnboardingMethodsDto,
}
