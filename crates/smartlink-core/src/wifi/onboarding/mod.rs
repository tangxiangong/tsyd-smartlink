//! 处理 Wi-Fi 配网命令，协调 BLE 和 SoftAP 流程与失败清理。

use smartlink_storage::diagnostics;
use std::{net::Ipv4Addr, time::Duration};

#[cfg(not(target_os = "android"))]
use btleplug::api::Manager as _;
use futures::future;
use tokio::time::timeout;

use crate::{desktop::host::EventSink, host, host::interfaces, wifi::provisioning, wifi::softap};

use smartlink_storage::trust::credentials::onboarding as passwords;

mod state;
mod types;

use state::validate_generation;
use types::{WifiOnboardingMethodCapabilityDto, WifiOnboardingMethodsDto};

pub use state::WifiOnboardingState;
pub(crate) use types::device_wifi_provision_error;
pub use types::{
    MobileWifiOnboardingInput, MobileWifiProvisioning, WifiOnboardingCapabilitiesDto,
    WifiOnboardingEndpointDto, WifiOnboardingErrorCode, WifiOnboardingErrorDto,
    WifiOnboardingErrorField, WifiOnboardingGenerationRequest, WifiOnboardingMethod,
    WifiOnboardingNetworkRecovery, WifiOnboardingPhase, WifiOnboardingStartRequest,
    WifiOnboardingStartResultDto, WifiOnboardingUnavailableReasonCode,
};

pub(crate) const CAPABILITY_PROBE_TIMEOUT: Duration = Duration::from_secs(1);
const ONBOARDING_SESSION_TIMEOUT: Duration = Duration::from_secs(120);

const fn onboarding_session_timeout_applies(method: WifiOnboardingMethod) -> bool {
    matches!(method, WifiOnboardingMethod::Ble)
}

#[cfg(target_os = "linux")]
fn softap_platform_service_available() -> bool {
    crate::host::network_manager::is_available().is_ok()
}

#[cfg(target_os = "android")]
fn softap_platform_service_available() -> bool {
    crate::host::android::call("supportsHotspot", "", "")
        .ok()
        .flatten()
        .as_deref()
        == Some("true")
}
#[cfg(target_os = "ios")]
fn softap_platform_service_available() -> bool {
    unsafe extern "C" {
        fn smartlink_has_hotspot_picker() -> bool;
    }
    unsafe { smartlink_has_hotspot_picker() }
}
#[cfg(not(any(target_os = "ios", target_os = "linux", target_os = "android")))]
fn softap_platform_service_available() -> bool {
    true
}

#[cfg(target_os = "ios")]
fn prefix_softap_join_supported() -> bool {
    unsafe extern "C" {
        fn smartlink_supports_prefix_hotspot_join() -> bool;
    }
    // SAFETY: this native function only checks the compile target and OS version.
    unsafe { smartlink_supports_prefix_hotspot_join() }
}

#[cfg(not(target_os = "ios"))]
fn prefix_softap_join_supported() -> bool {
    false
}

pub async fn wifi_onboarding_capabilities(
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<WifiOnboardingCapabilitiesDto, WifiOnboardingErrorDto> {
    diagnostics::operation(
        "wifi_onboarding_capabilities",
        diagnostic_context,
        true,
        async {
            validate_generation(request.generation)?;
            let (bluetooth_adapter_available, current_wifi_ssid) = future::join(
                timeout(CAPABILITY_PROBE_TIMEOUT, bluetooth_adapter_available()),
                timeout(
                    CAPABILITY_PROBE_TIMEOUT,
                    host::wifi::current_wifi_ssid_optional(),
                ),
            )
            .await;
            // 超时表示探测结果未知，不等同于“没有适配器”。保持现有 BLE 辅助入口可尝试，
            // 真实操作仍会由 BLE 后端返回准确的适配器错误。
            let bluetooth_adapter_available = bluetooth_adapter_available.unwrap_or(true);
            let current_wifi_ssid = current_wifi_ssid.ok().and_then(Result::ok).flatten();
            let wifi_adapter_available =
                tokio::task::spawn_blocking(interfaces::wifi_adapter_available)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or(false);
            let prefix_softap_join_available = prefix_softap_join_supported();
            let softap_platform_service_available = prefix_softap_join_available
                || tokio::task::spawn_blocking(softap_platform_service_available)
                    .await
                    .unwrap_or(false);
            let interfaces = tokio::task::spawn_blocking(interfaces::enumerate_ipv4_interfaces)
                .await
                .map_err(|_| WifiOnboardingErrorDto::internal())?
                .map_err(|_| {
                    WifiOnboardingErrorDto::new(
                        WifiOnboardingErrorCode::InterfaceUnavailable,
                        Some(WifiOnboardingErrorField::Interface),
                        true,
                    )
                })?;
            let already_on_product_softap = current_wifi_ssid.as_deref().is_some_and(|ssid| {
                softap::onboarding::parse_softap_product_suffix(ssid).is_some()
            });
            let softap_route_conflict = !already_on_product_softap
                && interfaces.iter().any(|interface| {
                    interfaces::subnet_overlaps(
                        interface.address,
                        interface.prefix_length,
                        Ipv4Addr::new(192, 168, 240, 1),
                        24,
                    )
                    .unwrap_or(true)
                });
            let softap_reason = if cfg!(any(target_os = "ios", target_os = "android"))
                && !softap_platform_service_available
            {
                Some(WifiOnboardingUnavailableReasonCode::PlatformUnsupported)
            } else if !softap_platform_service_available {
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
                prefix_soft_ap_join_available: prefix_softap_join_available
                    && softap_reason.is_none(),
                current_wifi_password_saved: match current_wifi_ssid.as_deref() {
                    Some(ssid) if cfg!(any(target_os = "ios", target_os = "android")) => {
                        passwords::load(ssid).await.ok().flatten().is_some()
                    }
                    _ => false,
                },
                current_wifi_ssid,
                system_provisioning_protocols: Vec::new(),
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

/// 已登记的 Ai-WB2 设备可回退。新固件上报的能力优先于型号识别。
pub(crate) fn mobile_wifi_provisioning(
    advertised_name: &str,
    reported: Option<MobileWifiProvisioning>,
) -> Option<MobileWifiProvisioning> {
    reported.or_else(|| {
        let name = advertised_name.trim().to_ascii_uppercase();
        let name = name.strip_suffix("-SETUP").unwrap_or(&name);
        let suffix_len = name.bytes().rev().take_while(u8::is_ascii_digit).count();
        let model = if suffix_len == 8 {
            &name[..name.len() - 8]
        } else {
            name
        };
        matches!(
            model,
            "TS-3003E"
                | "TS-1003A"
                | "TS-1003AH"
                | "TS-1003B"
                | "TS-1003BH"
                | "TS-1002A"
                | "TS-1002AH"
                | "TS-1002B"
                | "TS-1002BH"
                | "TS-1002C"
                | "TS-1002CH"
        )
        .then_some(MobileWifiProvisioning::Credentials)
    })
}

fn mobile_method_unavailable() -> WifiOnboardingErrorDto {
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::MethodUnavailable,
        Some(WifiOnboardingErrorField::Method),
        false,
    )
}

fn mobile_network_changed() -> WifiOnboardingErrorDto {
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
        Some(WifiOnboardingErrorField::TargetSsid),
        true,
    )
}

fn mobile_password_credentials(
    current: host::wifi::CurrentWifiNetworkDto,
    expected_ssid: &str,
    password: &str,
) -> Result<host::wifi::WifiCredentials, WifiOnboardingErrorDto> {
    if current.ssid != expected_ssid || current.can_share_credentials {
        return Err(mobile_network_changed());
    }
    if password.is_empty() && current.password_required == Some(true) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
            Some(WifiOnboardingErrorField::TargetPassword),
            true,
        ));
    }
    Ok(host::wifi::WifiCredentials {
        ssid: current.ssid,
        password: zeroize::Zeroizing::new(password.to_owned()),
    })
}

pub async fn wifi_onboarding_start(
    onboarding_state: &WifiOnboardingState,
    platform_state: &provisioning::WifiProvisioningState,
    desktop_ble_state: &crate::desktop::ble::DesktopBleState,
    request: WifiOnboardingStartRequest,
    mobile_input: Option<MobileWifiOnboardingInput>,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<WifiOnboardingStartResultDto, WifiOnboardingErrorDto> {
    diagnostics::operation("wifi_onboarding_start", diagnostic_context, false, async {
        let generation = request.generation();
        diagnostics::event(
            "INFO",
            "onboarding.start.requested",
            &format!("generation={generation} method={:?}", request.method()),
        );
        let _operation = onboarding_state.try_operation()?;
        onboarding_state.prepare(generation, request.method())?;
        onboarding_state.set_phase(generation, WifiOnboardingPhase::Provisioning)?;
        let operation = async {
            let prefix_join_requested = matches!(
                &request,
                WifiOnboardingStartRequest::Softap {
                    soft_ap_ssid: None,
                    ..
                }
            );
            if prefix_join_requested && !prefix_softap_join_supported() {
                return Err(mobile_method_unavailable());
            }
            if let WifiOnboardingStartRequest::Softap { pairing_pin, .. } = &request {
                crate::desktop::wifi::validate_pairing_pin(pairing_pin).map_err(|_| {
                    WifiOnboardingErrorDto::new(
                        WifiOnboardingErrorCode::PairingPinInvalid,
                        Some(WifiOnboardingErrorField::SoftApDevice),
                        true,
                    )
                })?;
            }
            // 必须在加入设备热点之前读取手机或电脑当前连接的网络。
            let target_credentials = match mobile_input.as_ref() {
                None => host::wifi::current_wifi_credentials().await,
                Some(
                    MobileWifiOnboardingInput::Password { expected_ssid, .. }
                    | MobileWifiOnboardingInput::SavedPassword { expected_ssid },
                ) => {
                    let device_name = match &request {
                        WifiOnboardingStartRequest::Ble {
                            advertised_name, ..
                        } => Some(advertised_name.as_str()),
                        WifiOnboardingStartRequest::Softap { soft_ap_ssid, .. } => {
                            soft_ap_ssid.as_deref()
                        }
                    };
                    // Prefix association discovers the device model before the credential transaction.
                    if device_name.is_some_and(|name| {
                        mobile_wifi_provisioning(name, None)
                            != Some(MobileWifiProvisioning::Credentials)
                    }) {
                        return Err(mobile_method_unavailable());
                    }
                    let current = host::wifi::current_wifi_network()
                        .await
                        .map_err(|_| mobile_network_changed())?;
                    if matches!(&request, WifiOnboardingStartRequest::Softap { soft_ap_ssid, .. }
                        if soft_ap_ssid.as_deref() == Some(current.ssid.as_str()))
                    {
                        return Err(mobile_network_changed());
                    }
                    if current.ssid != *expected_ssid || current.can_share_credentials {
                        return Err(mobile_network_changed());
                    }
                    let saved;
                    let password =
                        if let Some(MobileWifiOnboardingInput::Password { password, .. }) =
                            &mobile_input
                        {
                            password.as_str()
                        } else {
                            saved = passwords::load(expected_ssid)
                                .await
                                .ok()
                                .flatten()
                                .ok_or_else(|| {
                                    WifiOnboardingErrorDto::new(
                                        WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
                                        Some(WifiOnboardingErrorField::TargetPassword),
                                        true,
                                    )
                                })?;
                            saved.as_str()
                        };
                    Ok(mobile_password_credentials(
                        current,
                        expected_ssid,
                        password,
                    )?)
                }
                Some(MobileWifiOnboardingInput::System { protocol, .. }) => {
                    diagnostics::event(
                        "INFO",
                        "onboarding.system_provider_unavailable",
                        &format!("protocol={protocol:?}"),
                    );
                    // ESP32-C6 集成时在这里调用系统配网。系统取消、失败或缺少提供方均禁止降级为密码。
                    return Err(mobile_method_unavailable());
                }
            }
            .map_err(|raw_error| {
                diagnostics::event(
                    "ERROR",
                    "onboarding.host_credentials.failed",
                    &format!("generation={generation} raw_error={raw_error:?}"),
                );
                if host::wifi::is_wlan_access_denied(&raw_error) {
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
            onboarding_state.ensure_current(generation)?;
            if prefix_join_requested
                && softap::onboarding::parse_softap_product_suffix(&target_credentials.ssid)
                    .is_some()
            {
                return Err(mobile_network_changed());
            }
            softap::transport::validate_credentials(
                target_credentials.ssid.as_bytes(),
                target_credentials.password.as_bytes(),
            )?;
            match &request {
                WifiOnboardingStartRequest::Ble {
                    peripheral_id,
                    advertised_name,
                    ..
                } => match desktop_ble_state
                    .wifi_provision_credentials(
                        peripheral_id,
                        &target_credentials.ssid,
                        target_credentials.password.as_str(),
                    )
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
                            wifi_password_saved: false,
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
                        diagnostics::event(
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
                    if !host::wifi::current_wifi_is_24ghz(&target_credentials.ssid)
                    .await
                    .map_err(|raw_error| {
                        diagnostics::event(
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
                    diagnostics::event(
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
                    softap::onboarding::run_softap_onboarding(
                        onboarding_state,
                        platform_state,
                        softap::onboarding::SoftApOnboardingRequest {
                            generation,
                            soft_ap_ssid: soft_ap_ssid.as_deref(),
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
            Ok(mut result) => {
                if let Some(MobileWifiOnboardingInput::Password {
                    expected_ssid,
                    password,
                }) = &mobile_input
                    && !password.is_empty()
                {
                    result.wifi_password_saved =
                        passwords::save(expected_ssid, password).await.is_ok();
                    if !result.wifi_password_saved {
                        diagnostics::event("WARN", "onboarding.password.save_failed", "");
                    }
                }
                diagnostics::event(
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
                if let Some(MobileWifiOnboardingInput::SavedPassword { expected_ssid }) =
                    &mobile_input
                    && matches!(
                        error.code,
                        WifiOnboardingErrorCode::WifiAuthenticationFailed
                            | WifiOnboardingErrorCode::WifiCredentialsRejected
                    )
                    && passwords::forget(expected_ssid).await.is_err()
                {
                    diagnostics::event("WARN", "onboarding.password.forget_failed", "");
                }
                diagnostics::event(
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
                provisioning::cancel_platform_operation(platform_state);
                let restore_result = provisioning::restore_onboarding_network(platform_state).await;
                let restore_failed = match &restore_result {
                    Ok(()) => {
                        diagnostics::event(
                            "INFO",
                            "onboarding.network_restore.after_failure.succeeded",
                            &format!("generation={generation}"),
                        );
                        false
                    }
                    Err(raw_error) => {
                        diagnostics::event(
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

pub fn wifi_onboarding_finalize(
    onboarding_state: &WifiOnboardingState,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    diagnostics::operation_sync(
        "wifi_onboarding_finalize",
        diagnostic_context,
        false,
        || onboarding_state.finish(request.generation),
    )
}

pub async fn wifi_onboarding_restore_network(
    onboarding_state: &WifiOnboardingState,
    platform_state: &provisioning::WifiProvisioningState,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    diagnostics::operation(
        "wifi_onboarding_restore_network",
        diagnostic_context,
        false,
        async {
            onboarding_state.ensure_current(request.generation)?;
            let has_endpoint = onboarding_state
                .active_cleanup(request.generation)?
                .endpoint
                .is_some();
            provisioning::restore_onboarding_network(platform_state)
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

pub async fn wifi_onboarding_cancel(
    app: EventSink,
    onboarding_state: &WifiOnboardingState,
    platform_state: &provisioning::WifiProvisioningState,
    desktop_ble_state: &crate::desktop::ble::DesktopBleState,
    desktop_wifi_state: &crate::desktop::wifi::DesktopWifiState,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), WifiOnboardingErrorDto> {
    diagnostics::operation("wifi_onboarding_cancel", diagnostic_context, false, async {
        let cleanup = onboarding_state.active_cleanup(request.generation).ok();
        onboarding_state.invalidate(request.generation)?;
        provisioning::cancel_platform_operation(platform_state);
        if cleanup.as_ref().is_some_and(|cleanup| cleanup.scan_only)
            && !provisioning::network_restore_pending(platform_state)
        {
            return Ok(());
        }
        let _operation = onboarding_state.wait_for_operation().await;
        let mut cleanup_failed = provisioning::restore_onboarding_network(platform_state)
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

#[cfg(target_os = "android")]
pub(crate) async fn bluetooth_adapter_available() -> bool {
    tokio::task::spawn_blocking(|| crate::host::android::call("bleAvailable", "", ""))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .as_deref()
        == Some("true")
}
#[cfg(not(target_os = "android"))]
pub(crate) async fn bluetooth_adapter_available() -> bool {
    let Ok(manager) = crate::desktop::ble::new_manager().await else {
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
    fn rejects_caller_supplied_network_credentials() {
        use serde_json::json;
        let softap = json!({
            "generation": 8, "method": "softap", "softApSsid": "TS-3003E12345678-SETUP",
            "pairingPin": "345678", "targetPassword": "secret"
        });
        let ble = json!({
            "generation": 8, "method": "ble", "peripheralId": "AA-BB",
            "advertisedName": "TS-CPR100", "targetSsid": "Office"
        });
        assert!(serde_json::from_value::<WifiOnboardingStartRequest>(softap).is_err());
        assert!(serde_json::from_value::<WifiOnboardingStartRequest>(ble).is_err());
    }

    #[test]
    fn mobile_password_fallback_is_limited_to_known_legacy_models() {
        use super::{MobileWifiProvisioning, mobile_wifi_provisioning};
        for name in ["TS-3003E20260001-SETUP", "TS-1003AH20260001", "TS-1002C"] {
            assert_eq!(
                mobile_wifi_provisioning(name, None),
                Some(MobileWifiProvisioning::Credentials)
            );
        }
        assert_eq!(mobile_wifi_provisioning("TS-1003AX20260001", None), None);
        let system = MobileWifiProvisioning::System {
            protocol: super::types::MobileWifiSystemProtocol::Dpp,
        };
        assert_eq!(
            mobile_wifi_provisioning("TS-3003E20260001", Some(system.clone())),
            Some(system)
        );
    }

    #[test]
    fn mobile_password_is_bound_to_the_current_encrypted_network() {
        use super::{host::wifi::CurrentWifiNetworkDto, mobile_password_credentials};
        let secured = CurrentWifiNetworkDto {
            ssid: "Clinic".into(),
            can_share_credentials: false,
            password_required: Some(true),
        };
        assert!(mobile_password_credentials(secured.clone(), "Guest", "test pass").is_err());
        assert!(mobile_password_credentials(secured.clone(), "Clinic", "").is_err());
        let open = CurrentWifiNetworkDto {
            can_share_credentials: true,
            password_required: Some(false),
            ..secured.clone()
        };
        assert!(mobile_password_credentials(open, "Clinic", "test pass").is_err());
        let unknown = CurrentWifiNetworkDto {
            password_required: None,
            ..secured.clone()
        };
        let credentials = mobile_password_credentials(unknown, "Clinic", "").unwrap();
        assert!(credentials.password.is_empty());
        let credentials = mobile_password_credentials(secured, "Clinic", "test pass").unwrap();
        assert_eq!(credentials.ssid, "Clinic");
        assert_eq!(credentials.password.as_str(), "test pass");
    }

    #[test]
    fn native_hotspot_onboarding_rejects_invalid_pin_before_platform_access() {
        use serde_json::json;
        crate::desktop::host::async_runtime::block_on(async {
            let client = crate::client::Client::new();
            let error = client
                .invoke(
                    "wifi_onboarding_start",
                    json!({"request":{
                        "method":"softap", "generation":1, "softApSsid":"TS-3003E-SETUP",
                        "pairingPin":"bad"
                    }}),
                )
                .await
                .unwrap_err();
            assert_eq!(error["code"], "pairingPinInvalid");
            assert_eq!(error["field"], "softApDevice");
        });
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
