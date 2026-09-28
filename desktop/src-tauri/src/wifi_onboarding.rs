//! Shared WiFi-onboarding DTOs, cancellation state, and top-level dispatch only.

use std::{net::Ipv4Addr, sync::Mutex, time::Duration};

use btleplug::{api::Manager as _, platform::Manager};
use futures::future;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tokio::{
    sync::{Mutex as AsyncMutex, MutexGuard},
    time::{Instant, timeout},
};
use zeroize::Zeroize;

use crate::{host_wifi, network_interfaces, softap_onboarding, wifi_provisioning};

pub(crate) const CAPABILITY_PROBE_TIMEOUT: Duration = Duration::from_secs(1);
const ONBOARDING_SESSION_TIMEOUT: Duration = Duration::from_secs(120);

const fn onboarding_session_timeout_applies(method: WifiOnboardingMethod) -> bool {
    matches!(method, WifiOnboardingMethod::Ble)
}

#[cfg(target_os = "linux")]
fn softap_platform_service_available() -> bool {
    crate::network_manager::is_available().is_ok()
}

#[cfg(not(target_os = "linux"))]
fn softap_platform_service_available() -> bool {
    true
}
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
    },
    Softap {
        generation: u64,
        soft_ap_ssid: String,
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
    #[expect(
        dead_code,
        reason = "the serialized API keeps the recoverable manual-network state"
    )]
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

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveOperation {
    generation: u64,
    method: WifiOnboardingMethod,
    phase: WifiOnboardingPhase,
    device_session_id: Option<u32>,
    peripheral_id: Option<String>,
    endpoint: Option<WifiOnboardingEndpointDto>,
    scan_only: bool,
    started_at: Instant,
    phase_started_at: Instant,
}

#[derive(Debug, Default)]
struct WifiOnboardingInner {
    latest_generation: u64,
    active: Option<ActiveOperation>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ActiveCleanup {
    scan_only: bool,
    peripheral_id: Option<String>,
    endpoint: Option<WifiOnboardingEndpointDto>,
}

#[derive(Debug, Default)]
pub struct WifiOnboardingState {
    inner: Mutex<WifiOnboardingInner>,
    operation: AsyncMutex<()>,
}

impl WifiOnboardingState {
    pub fn prepare(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
    ) -> Result<(), WifiOnboardingErrorDto> {
        self.prepare_inner(generation, method, false)
    }

    pub fn prepare_scan(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
    ) -> Result<(), WifiOnboardingErrorDto> {
        self.prepare_inner(generation, method, true)
    }

    fn prepare_inner(
        &self,
        generation: u64,
        method: WifiOnboardingMethod,
        scan_only: bool,
    ) -> Result<(), WifiOnboardingErrorDto> {
        validate_generation(generation)?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        if let Some(active) = inner.active.as_mut() {
            if active.generation == generation && active.method == method {
                if !scan_only {
                    active.scan_only = false;
                }
                return Ok(());
            }
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::OperationBusy,
                None,
                true,
            ));
        }
        if generation <= inner.latest_generation {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::OperationBusy,
                None,
                true,
            ));
        }
        inner.latest_generation = generation;
        inner.active = Some(ActiveOperation {
            generation,
            method,
            phase: WifiOnboardingPhase::Preparing,
            device_session_id: None,
            peripheral_id: None,
            endpoint: None,
            scan_only,
            started_at: Instant::now(),
            phase_started_at: Instant::now(),
        });
        crate::diagnostic_log::event(
            "INFO",
            "onboarding.generation.started",
            &format!("generation={generation} method={method:?} scan_only={scan_only}"),
        );
        Ok(())
    }

    pub fn set_phase(
        &self,
        generation: u64,
        phase: WifiOnboardingPhase,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        let previous_phase = active.phase;
        let phase_elapsed_ms = active.phase_started_at.elapsed().as_millis();
        let total_elapsed_ms = active.started_at.elapsed().as_millis();
        active.phase = phase;
        active.phase_started_at = Instant::now();
        crate::diagnostic_log::event(
            "INFO",
            "onboarding.phase.changed",
            &format!(
                "generation={generation} method={:?} from={previous_phase:?} to={phase:?} phase_elapsed_ms={phase_elapsed_ms} total_elapsed_ms={total_elapsed_ms}",
                active.method
            ),
        );
        Ok(())
    }

    pub fn set_device_session(
        &self,
        generation: u64,
        device_session_id: u32,
    ) -> Result<(), WifiOnboardingErrorDto> {
        if device_session_id == 0 {
            return Err(WifiOnboardingErrorDto::internal());
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        active.device_session_id = Some(device_session_id);
        crate::diagnostic_log::event(
            "INFO",
            "onboarding.device_session.received",
            &format!("generation={generation} device_session_id={device_session_id}"),
        );
        Ok(())
    }

    pub fn set_resources(
        &self,
        generation: u64,
        peripheral_id: Option<String>,
        endpoint: WifiOnboardingEndpointDto,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_mut()
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        if active.generation != generation {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        active.peripheral_id = peripheral_id;
        crate::diagnostic_log::event(
            "INFO",
            "onboarding.endpoint.received",
            &format!(
                "generation={generation} endpoint={}:{}",
                endpoint.host, endpoint.port
            ),
        );
        active.endpoint = Some(endpoint);
        Ok(())
    }

    fn active_cleanup(&self, generation: u64) -> Result<ActiveCleanup, WifiOnboardingErrorDto> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let active = inner
            .active
            .as_ref()
            .filter(|active| active.generation == generation)
            .ok_or_else(WifiOnboardingErrorDto::cancelled)?;
        Ok(ActiveCleanup {
            scan_only: active.scan_only,
            peripheral_id: active.peripheral_id.clone(),
            endpoint: active.endpoint.clone(),
        })
    }

    pub fn ensure_current(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        inner
            .active
            .as_ref()
            .is_some_and(|active| active.generation == generation)
            .then_some(())
            .ok_or_else(WifiOnboardingErrorDto::cancelled)
    }

    pub fn invalidate(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        validate_generation(generation)?;
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        match inner.active.as_ref() {
            Some(active) if active.generation != generation => {
                Err(WifiOnboardingErrorDto::cancelled())
            }
            Some(_) => {
                inner.active = None;
                Ok(())
            }
            None if generation <= inner.latest_generation => Ok(()),
            None => {
                inner.latest_generation = generation;
                Ok(())
            }
        }
    }

    pub fn finish(&self, generation: u64) -> Result<(), WifiOnboardingErrorDto> {
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        match inner.active.as_ref() {
            Some(active) if active.generation == generation => {
                crate::diagnostic_log::event(
                    "INFO",
                    "onboarding.generation.finished",
                    &format!(
                        "generation={generation} method={:?} total_elapsed_ms={}",
                        active.method,
                        active.started_at.elapsed().as_millis()
                    ),
                );
                inner.active = None;
                Ok(())
            }
            Some(_) | None => Err(WifiOnboardingErrorDto::cancelled()),
        }
    }

    pub fn try_operation(&self) -> Result<MutexGuard<'_, ()>, WifiOnboardingErrorDto> {
        self.operation.try_lock().map_err(|_| {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::OperationBusy, None, true)
        })
    }

    pub async fn wait_for_operation(&self) -> MutexGuard<'_, ()> {
        self.operation.lock().await
    }
}

fn validate_generation(generation: u64) -> Result<(), WifiOnboardingErrorDto> {
    (generation != 0)
        .then_some(())
        .ok_or_else(|| WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::Internal, None, false))
}

#[tauri::command]
pub async fn wifi_onboarding_capabilities(
    app: AppHandle,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<WifiOnboardingCapabilitiesDto, WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation(
        "wifi_onboarding_capabilities",
        diagnostic_context,
        true,
        async {
            validate_generation(request.generation)?;
            let (bluetooth_adapter_available, current_wifi_ssid) = future::join(
                timeout(CAPABILITY_PROBE_TIMEOUT, bluetooth_adapter_available()),
                timeout(
                    CAPABILITY_PROBE_TIMEOUT,
                    host_wifi::current_wifi_ssid_optional(&app),
                ),
            )
            .await;
            // 超时表示探测结果未知，不等同于“没有适配器”。保持现有 BLE 辅助入口可尝试，
            // 真实操作仍会由 BLE 后端返回准确的适配器错误。
            let bluetooth_adapter_available = bluetooth_adapter_available.unwrap_or(true);
            let current_wifi_ssid = current_wifi_ssid.ok().and_then(Result::ok).flatten();
            let wifi_adapter_available =
                tokio::task::spawn_blocking(network_interfaces::wifi_adapter_available)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or(false);
            let softap_platform_service_available =
                tokio::task::spawn_blocking(softap_platform_service_available)
                    .await
                    .unwrap_or(false);
            let interfaces =
                tokio::task::spawn_blocking(network_interfaces::enumerate_ipv4_interfaces)
                    .await
                    .map_err(|_| WifiOnboardingErrorDto::internal())?
                    .map_err(|_| {
                        WifiOnboardingErrorDto::new(
                            WifiOnboardingErrorCode::InterfaceUnavailable,
                            Some(WifiOnboardingErrorField::Interface),
                            true,
                        )
                    })?;
            let already_on_product_softap = current_wifi_ssid
                .as_deref()
                .is_some_and(|ssid| softap_onboarding::parse_softap_product_suffix(ssid).is_some());
            let softap_route_conflict = !already_on_product_softap
                && interfaces.iter().any(|interface| {
                    network_interfaces::subnet_overlaps(
                        interface.address,
                        interface.prefix_length,
                        Ipv4Addr::new(192, 168, 240, 1),
                        24,
                    )
                    .unwrap_or(true)
                });
            let softap_reason = if !softap_platform_service_available {
                Some(WifiOnboardingUnavailableReasonCode::NetworkManagerUnavailable)
            } else if !wifi_adapter_available {
                Some(WifiOnboardingUnavailableReasonCode::WifiAdapterUnavailable)
            } else if softap_route_conflict {
                Some(WifiOnboardingUnavailableReasonCode::SoftApRouteConflict)
            } else {
                None
            };
            Ok(WifiOnboardingCapabilitiesDto {
                generation: request.generation,
                bluetooth_adapter_available,
                wifi_adapter_available,
                current_wifi_ssid,
                methods: WifiOnboardingMethodsDto {
                    ble: WifiOnboardingMethodCapabilityDto {
                        available: bluetooth_adapter_available,
                        reason_code: if !bluetooth_adapter_available {
                            Some(WifiOnboardingUnavailableReasonCode::BluetoothAdapterUnavailable)
                        } else {
                            None
                        },
                    },
                    softap: WifiOnboardingMethodCapabilityDto {
                        available: softap_reason.is_none(),
                        reason_code: softap_reason,
                    },
                },
            })
        },
    )
    .await
}

#[tauri::command]
pub async fn wifi_onboarding_start(
    app: AppHandle,
    onboarding_state: State<'_, WifiOnboardingState>,
    platform_state: State<'_, wifi_provisioning::WifiProvisioningState>,
    desktop_ble_state: State<'_, crate::desktop_ble::DesktopBleState>,
    request: WifiOnboardingStartRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<WifiOnboardingStartResultDto, WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation("wifi_onboarding_start", diagnostic_context, false, async {
        let generation = request.generation();
        crate::diagnostic_log::event(
            "INFO",
            "onboarding.start.requested",
            &format!("generation={generation} method={:?}", request.method()),
        );
        let _operation = onboarding_state.try_operation()?;
        onboarding_state.prepare(generation, request.method())?;
        onboarding_state.set_phase(generation, WifiOnboardingPhase::Provisioning)?;
        let operation = async {
            match &request {
                WifiOnboardingStartRequest::Ble {
                    peripheral_id,
                    advertised_name,
                    ..
                } => match desktop_ble_state
                    .wifi_provision_current(&app, peripheral_id)
                    .await
                {
                    Ok(endpoint) => {
                        let endpoint = WifiOnboardingEndpointDto {
                            host: endpoint.host,
                            port: endpoint.port,
                        };
                        onboarding_state
                            .set_phase(generation, WifiOnboardingPhase::WaitingForDeviceNetwork)?;
                        Ok(WifiOnboardingStartResultDto {
                            generation,
                            method: WifiOnboardingMethod::Ble,
                            endpoint,
                            device_session_id: None,
                            advertised_name: advertised_name.clone(),
                            source_peripheral_id: Some(peripheral_id.clone()),
                            network_recovery: WifiOnboardingNetworkRecovery::NotRequired,
                        })
                    }
                    Err(raw_error) => {
                        crate::diagnostic_log::event(
                            "ERROR",
                            "onboarding.ble.provision.failed",
                            &format!("generation={generation} raw_error={raw_error:?}"),
                        );
                        Err(raw_error.into_onboarding_error())
                    }
                },
                WifiOnboardingStartRequest::Softap {
                    soft_ap_ssid,
                    pairing_pin,
                    ..
                } => {
                    let target_credentials = host_wifi::current_wifi_credentials(&app)
                        .await
                        .map_err(|raw_error| {
                            crate::diagnostic_log::event(
                                "ERROR",
                                "onboarding.host_credentials.failed",
                                &format!("generation={generation} raw_error={raw_error:?}"),
                            );
                            if host_wifi::is_wlan_access_denied(&raw_error) {
                                return WifiOnboardingErrorDto::new(
                                    WifiOnboardingErrorCode::WlanAccessDenied,
                                    Some(WifiOnboardingErrorField::Interface),
                                    true,
                                );
                            }
                            WifiOnboardingErrorDto::new(
                                WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
                                Some(WifiOnboardingErrorField::TargetPassword),
                                true,
                            )
                        })?;
                    if !host_wifi::current_wifi_is_24ghz(&target_credentials.ssid)
                    .await
                    .map_err(|raw_error| {
                        crate::diagnostic_log::event(
                            "ERROR",
                            "onboarding.host_band.failed",
                            &format!(
                                "generation={generation} target_ssid={:?} raw_error={raw_error:?}",
                                target_credentials.ssid
                            ),
                        );
                        WifiOnboardingErrorDto::new(
                            WifiOnboardingErrorCode::InterfaceUnavailable,
                            Some(WifiOnboardingErrorField::Interface),
                            true,
                        )
                    })?
                {
                    crate::diagnostic_log::event(
                        "WARN",
                        "onboarding.host_band.unsupported",
                        &format!(
                            "generation={generation} target_ssid={:?} detected_band=non_2_4ghz",
                            target_credentials.ssid
                        ),
                    );
                    return Err(WifiOnboardingErrorDto::new(
                        WifiOnboardingErrorCode::TargetWifiBandUnsupported,
                        Some(WifiOnboardingErrorField::TargetSsid),
                        false,
                    ));
                }
                    softap_onboarding::run_softap_onboarding(
                        &app,
                        &onboarding_state,
                        &platform_state,
                        softap_onboarding::SoftApOnboardingRequest {
                            generation,
                            soft_ap_ssid,
                            pairing_pin,
                            target_ssid: target_credentials.ssid.as_str(),
                            target_password: target_credentials.password.as_str(),
                        },
                    )
                    .await
                }
            }
        };
        let result = if !onboarding_session_timeout_applies(request.method()) {
            operation.await
        } else {
            match timeout(ONBOARDING_SESSION_TIMEOUT, operation).await {
                Ok(result) => result,
                Err(_) => Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::TimedOut,
                    None,
                    true,
                )),
            }
        };
        match result {
            Ok(result) => {
                crate::diagnostic_log::event(
                    "INFO",
                    "onboarding.start.succeeded",
                    &format!(
                        "generation={generation} method={:?} endpoint={}:{} network_recovery={:?}",
                        result.method,
                        result.endpoint.host,
                        result.endpoint.port,
                        result.network_recovery
                    ),
                );
                let peripheral_id = match &request {
                    WifiOnboardingStartRequest::Ble { peripheral_id, .. } => {
                        Some(peripheral_id.clone())
                    }
                    _ => None,
                };
                if let Err(error) = onboarding_state.set_resources(
                    generation,
                    peripheral_id.clone(),
                    result.endpoint.clone(),
                ) {
                    if let Some(peripheral_id) = peripheral_id {
                        let _ = desktop_ble_state.disconnect(&peripheral_id).await;
                    }
                    let _ = onboarding_state.finish(generation);
                    return Err(error);
                }
                if let Some(peripheral_id) = peripheral_id {
                    let _ = desktop_ble_state.disconnect(&peripheral_id).await;
                }
                Ok(result)
            }
            Err(error) => {
                crate::diagnostic_log::event(
                    "ERROR",
                    "onboarding.start.failed",
                    &format!(
                        "generation={generation} method={:?} code={:?} field={:?} retryable={}",
                        request.method(),
                        error.code,
                        error.field,
                        error.retryable
                    ),
                );
                wifi_provisioning::cancel_platform_operation(&platform_state);
                let restore_result =
                    wifi_provisioning::restore_onboarding_network(&platform_state).await;
                let restore_failed = match &restore_result {
                    Ok(()) => {
                        crate::diagnostic_log::event(
                            "INFO",
                            "onboarding.network_restore.after_failure.succeeded",
                            &format!("generation={generation}"),
                        );
                        false
                    }
                    Err(raw_error) => {
                        crate::diagnostic_log::event(
                            "ERROR",
                            "onboarding.network_restore.after_failure.failed",
                            &format!("generation={generation} raw_error={raw_error:?}"),
                        );
                        true
                    }
                };
                if let WifiOnboardingStartRequest::Ble { peripheral_id, .. } = &request {
                    let _ = desktop_ble_state.disconnect(peripheral_id).await;
                }
                if restore_failed {
                    let _ = onboarding_state
                        .set_phase(generation, WifiOnboardingPhase::WaitingForNetworkRestore);
                    Err(WifiOnboardingErrorDto::new(
                        WifiOnboardingErrorCode::NetworkRestoreFailed,
                        None,
                        true,
                    ))
                } else {
                    let _ = onboarding_state.finish(generation);
                    Err(error)
                }
            }
        }
    })
    .await
}

#[tauri::command]
pub fn wifi_onboarding_finalize(
    onboarding_state: State<'_, WifiOnboardingState>,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation_sync(
        "wifi_onboarding_finalize",
        diagnostic_context,
        false,
        || onboarding_state.finish(request.generation),
    )
}

#[tauri::command]
pub async fn wifi_onboarding_restore_network(
    onboarding_state: State<'_, WifiOnboardingState>,
    platform_state: State<'_, wifi_provisioning::WifiProvisioningState>,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation(
        "wifi_onboarding_restore_network",
        diagnostic_context,
        false,
        async {
            onboarding_state.ensure_current(request.generation)?;
            let has_endpoint = onboarding_state
                .active_cleanup(request.generation)?
                .endpoint
                .is_some();
            wifi_provisioning::restore_onboarding_network(&platform_state)
                .await
                .map_err(|_| {
                    WifiOnboardingErrorDto::new(
                        WifiOnboardingErrorCode::NetworkRestoreFailed,
                        None,
                        true,
                    )
                })?;
            if has_endpoint {
                onboarding_state
                    .set_phase(request.generation, WifiOnboardingPhase::ConnectingTelemetry)
            } else {
                onboarding_state.finish(request.generation)
            }
        },
    )
    .await
}

#[tauri::command]
pub async fn wifi_onboarding_cancel(
    app: AppHandle,
    onboarding_state: State<'_, WifiOnboardingState>,
    platform_state: State<'_, wifi_provisioning::WifiProvisioningState>,
    desktop_ble_state: State<'_, crate::desktop_ble::DesktopBleState>,
    desktop_wifi_state: State<'_, crate::desktop_wifi::DesktopWifiState>,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation("wifi_onboarding_cancel", diagnostic_context, false, async {
        let cleanup = onboarding_state.active_cleanup(request.generation).ok();
        onboarding_state.invalidate(request.generation)?;
        wifi_provisioning::cancel_platform_operation(&platform_state);
        if cleanup.as_ref().is_some_and(|cleanup| cleanup.scan_only)
            && !wifi_provisioning::network_restore_pending(&platform_state)
        {
            return Ok(());
        }
        let _operation = onboarding_state.wait_for_operation().await;
        let mut cleanup_failed = wifi_provisioning::restore_onboarding_network(&platform_state)
            .await
            .is_err();
        if let Some(cleanup) = cleanup {
            if let Some(peripheral_id) = cleanup.peripheral_id {
                cleanup_failed |= desktop_ble_state.disconnect(&peripheral_id).await.is_err();
            }
            if let Some(endpoint) = cleanup.endpoint {
                let endpoint = format!("{}:{}", endpoint.host, endpoint.port);
                cleanup_failed |= desktop_wifi_state.disconnect(app, &endpoint).await.is_err();
            }
        }
        if cleanup_failed {
            Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::CancelFailed,
                None,
                true,
            ))
        } else {
            Ok(())
        }
    })
    .await
}

pub(crate) async fn bluetooth_adapter_available() -> bool {
    let Ok(manager) = Manager::new().await else {
        return false;
    };
    manager
        .adapters()
        .await
        .is_ok_and(|adapters| !adapters.is_empty())
}

pub(crate) fn valid_device_ipv4(address: Ipv4Addr) -> bool {
    !address.is_unspecified()
        && !address.is_loopback()
        && !address.is_multicast()
        && !address.is_broadcast()
        && !address.is_link_local()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn method_serialization_uses_only_product_names() {
        assert_eq!(
            serde_json::to_string(&[WifiOnboardingMethod::Ble, WifiOnboardingMethod::Softap])
                .unwrap(),
            r#"["ble","softap"]"#
        );
    }

    #[test]
    fn only_ble_uses_the_global_120_second_timeout() {
        assert!(!onboarding_session_timeout_applies(
            WifiOnboardingMethod::Softap
        ));
        assert!(onboarding_session_timeout_applies(
            WifiOnboardingMethod::Ble
        ));
    }

    #[test]
    fn request_deserialization_matches_the_frontend_tagged_union() {
        let request: WifiOnboardingStartRequest = serde_json::from_value(serde_json::json!({
            "generation": 7,
            "method": "softap",
            "softApSsid": "TS-3003E12345678-SETUP",
            "pairingPin": "345678"
        }))
        .unwrap();

        assert_eq!(request.generation(), 7);
        assert_eq!(request.method(), WifiOnboardingMethod::Softap);
    }

    #[test]
    fn cancellation_invalidates_only_the_active_generation() {
        let state = WifiOnboardingState::default();
        state.prepare(3, WifiOnboardingMethod::Softap).unwrap();

        assert!(state.invalidate(2).is_err());
        assert!(state.ensure_current(3).is_ok());
        state.invalidate(3).unwrap();
        assert!(state.ensure_current(3).is_err());
    }

    #[test]
    fn scan_only_operation_becomes_restorable_before_provisioning() {
        let state = WifiOnboardingState::default();
        state.prepare_scan(3, WifiOnboardingMethod::Softap).unwrap();
        assert!(state.active_cleanup(3).unwrap().scan_only);

        state.prepare(3, WifiOnboardingMethod::Softap).unwrap();
        assert!(!state.active_cleanup(3).unwrap().scan_only);
    }

    #[test]
    fn reserved_endpoint_is_available_to_cancellation_before_completion() {
        let state = WifiOnboardingState::default();
        let endpoint = WifiOnboardingEndpointDto {
            host: "192.168.10.25".to_string(),
            port: 3333,
        };
        state.prepare(4, WifiOnboardingMethod::Softap).unwrap();
        state.set_resources(4, None, endpoint.clone()).unwrap();

        assert_eq!(state.active_cleanup(4).unwrap().endpoint, Some(endpoint));
        state.invalidate(4).unwrap();
        assert!(state.ensure_current(4).is_err());
    }

    #[test]
    fn completed_generation_cannot_be_reopened() {
        let state = WifiOnboardingState::default();
        state.prepare(4, WifiOnboardingMethod::Softap).unwrap();
        state.finish(4).unwrap();

        assert!(state.prepare(4, WifiOnboardingMethod::Softap).is_err());
        assert!(state.prepare(5, WifiOnboardingMethod::Softap).is_ok());
    }

    #[test]
    fn linux_network_manager_reason_matches_the_frontend_contract() {
        assert_eq!(
            serde_json::to_string(&WifiOnboardingUnavailableReasonCode::NetworkManagerUnavailable)
                .unwrap(),
            r#""networkManagerUnavailable""#
        );
    }

    #[test]
    fn host_credential_failure_is_structured_without_raw_system_text() {
        let error = WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
            Some(WifiOnboardingErrorField::TargetPassword),
            true,
        );
        assert_eq!(
            serde_json::to_string(&error).unwrap(),
            r#"{"code":"hostWifiCredentialsUnavailable","field":"targetPassword","retryable":true}"#
        );
    }

    #[test]
    fn missing_target_wifi_has_its_own_user_facing_error() {
        let error = device_wifi_provision_error(69);

        assert_eq!(error.code, WifiOnboardingErrorCode::TargetWifiNotFound);
    }

    #[test]
    fn device_scan_failure_is_distinct_from_missing_target_wifi() {
        let error = device_wifi_provision_error(70);

        assert_eq!(error.code, WifiOnboardingErrorCode::DeviceWifiScanFailed);
    }
}
