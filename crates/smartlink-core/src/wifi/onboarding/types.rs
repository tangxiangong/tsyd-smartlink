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

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum MobileWifiProvisioning {
    /// 使用现有 BLE 或 SoftAP 凭据协议，例如采用 2939 固件的 Ai-WB2。
    Credentials,
    /// 设备声明支持系统入网，由后续模组的配网发现流程报告。
    System { protocol: MobileWifiSystemProtocol },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MobileWifiSystemProtocol {
    Dpp,
    Matter,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum MobileWifiOnboardingInput {
    Password {
        expected_ssid: String,
        password: String,
    },
    SavedPassword {
        expected_ssid: String,
    },
    /// 根据已鉴权的设备身份，从设备读取 DPP 或 Matter 的引导信息。
    System {
        protocol: MobileWifiSystemProtocol,
    },
}

impl Drop for MobileWifiOnboardingInput {
    fn drop(&mut self) {
        if let Self::Password { password, .. } = self {
            password.zeroize();
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "method",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WifiOnboardingStartRequest {
    Ble {
        generation: u64,
        peripheral_id: String,
        advertised_name: String,
    },
    Softap {
        generation: u64,
        soft_ap_ssid: Option<String>,
        pairing_pin: String,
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

impl Drop for WifiOnboardingStartRequest {
    fn drop(&mut self) {
        match self {
            Self::Ble {
                peripheral_id,
                advertised_name,
                ..
            } => {
                peripheral_id.zeroize();
                advertised_name.zeroize();
            }
            Self::Softap {
                soft_ap_ssid,
                pairing_pin,
                ..
            } => {
                soft_ap_ssid.zeroize();
                pairing_pin.zeroize();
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
    /// Set only after the system credential store accepts the password.
    pub wifi_password_saved: bool,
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
    pub prefix_soft_ap_join_available: bool,
    pub current_wifi_password_saved: bool,
    pub current_wifi_ssid: Option<String>,
    pub system_provisioning_protocols: Vec<MobileWifiSystemProtocol>,
    pub methods: WifiOnboardingMethodsDto,
}
