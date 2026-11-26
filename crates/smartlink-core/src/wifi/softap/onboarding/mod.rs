//! 协调加入设备热点、下发配网凭据、恢复原网络和确认设备入网结果。

use smartlink_protocol::devices::profile_id_for_device_name;
use smartlink_storage::diagnostics;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::Serialize;
use zeroize::Zeroizing;

use crate::{
    host,
    host::interfaces,
    wifi::onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingMethod, WifiOnboardingNetworkRecovery, WifiOnboardingPhase,
        WifiOnboardingStartResultDto, WifiOnboardingState,
    },
    wifi::provisioning,
    wifi::softap::transport::{SoftApProvisionResultError, SoftApUdpSession},
};
use smartlink_protocol::common::wifi::softap::SoftApIdentity;

mod scan;
mod transaction;

pub use scan::{parse_softap_product_suffix, wifi_onboarding_softap_scan};
use transaction::prepare_softap_provision_transaction;

const SOFTAP_ADDRESS: std::net::Ipv4Addr = std::net::Ipv4Addr::new(192, 168, 240, 1);
const DEVICE_TCP_PORT: u16 = 18_080;
const SOFTAP_TCP_WAIT: Duration = Duration::from_secs(20);
const SOFTAP_RESULT_INTERFACE_POLL: Duration = Duration::from_millis(200);
static PLATFORM_SCAN_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftApCandidateDto {
    pub id: String,
    pub ssid: String,
    pub display_name: String,
    pub product_suffix: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rssi: Option<i32>,
    #[cfg(any(target_os = "ios", target_os = "android"))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mobile_wifi_provisioning: Option<crate::wifi::onboarding::MobileWifiProvisioning>,
}

pub(crate) struct SoftApOnboardingRequest<'a> {
    pub generation: u64,
    pub soft_ap_ssid: Option<&'a str>,
    pub pairing_pin: &'a str,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
}

/// SoftAP 终态发现依赖“广播发出、设备单播回复”。Windows 防火墙的
/// `AllowUnicastResponseToMulticast` 被策略关闭时，该回包会被静默丢弃，链路本身
/// 却完全正常。仅在探测确认策略被关闭时改写错误码，避免把普通网络故障误报成策略问题。
fn map_broadcast_transport_error(error: WifiOnboardingErrorDto) -> WifiOnboardingErrorDto {
    let transport = matches!(
        error.code,
        WifiOnboardingErrorCode::TimedOut | WifiOnboardingErrorCode::DeviceNetworkUnreachable
    );
    if !transport {
        return error;
    }
    match interfaces::broadcast_reply_blocked() {
        Some(true) => {
            diagnostics::event(
                "ERROR",
                "softap.result_udp.broadcast_reply_blocked",
                "policy=AllowUnicastResponseToMulticast active_profile=blocked",
            );
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::BroadcastReplyBlocked,
                Some(WifiOnboardingErrorField::Interface),
                true,
            )
        }
        _ => error,
    }
}

pub async fn run_softap_onboarding(
    onboarding_state: &WifiOnboardingState,
    platform_state: &provisioning::WifiProvisioningState,
    request: SoftApOnboardingRequest<'_>,
) -> Result<WifiOnboardingStartResultDto, WifiOnboardingErrorDto> {
    let SoftApOnboardingRequest {
        generation,
        soft_ap_ssid,
        pairing_pin,
        target_ssid,
        target_password,
    } = request;
    let started_at = std::time::Instant::now();
    diagnostics::event(
        "INFO",
        "softap.provision.started",
        &format!(
            "generation={generation} softap_ssid={soft_ap_ssid:?} target_ssid={target_ssid:?}"
        ),
    );
    if PLATFORM_SCAN_ACTIVE.load(Ordering::Acquire) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::OperationBusy,
            Some(WifiOnboardingErrorField::Method),
            true,
        ));
    }
    let wifi_available = tokio::task::spawn_blocking(interfaces::wifi_adapter_available)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(false);
    if !wifi_available {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::MethodUnavailable,
            Some(WifiOnboardingErrorField::Method),
            false,
        ));
    }
    let parse_identity = |ssid: &str| {
        SoftApIdentity::from_ssid(ssid).map_err(|_| {
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            )
        })
    };
    let selected_identity = soft_ap_ssid.map(parse_identity).transpose()?;
    host::wifi::ensure_wifi_info_access()
        .await
        .map_err(|raw_error| {
            diagnostics::event(
                "ERROR",
                "softap.wifi_info_access.failed",
                &format!("generation={generation} raw_error={raw_error:?}"),
            );
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::InterfaceUnavailable,
                Some(WifiOnboardingErrorField::Interface),
                true,
            )
        })?;
    let selected_ssid = selected_identity
        .as_ref()
        .map(|identity| identity.ssid.as_str());
    ensure_no_softap_route_conflict(selected_ssid).await?;
    onboarding_state.ensure_current(generation)?;

    let join_error = |raw_error: String| {
        diagnostics::event(
            "ERROR",
            "softap.join.failed",
            &format!(
                "generation={generation} softap_ssid={soft_ap_ssid:?} raw_error={raw_error:?}"
            ),
        );
        if provisioning::network_restore_pending(platform_state) {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::NetworkRestoreFailed, None, true)
        } else {
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::SoftApJoinFailed,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            )
        }
    };
    let device_display_name = match selected_identity {
        Some(identity) => {
            let name = identity.display_name();
            provisioning::join_softap_with_password(
                platform_state,
                identity.ssid,
                identity.psk,
                target_ssid.to_owned(),
                Zeroizing::new(target_password.to_owned()),
            )
            .await
            .map_err(join_error)?;
            name
        }
        #[cfg(target_os = "ios")]
        None => {
            let associated_ssid = provisioning::join_softap_by_prefix(
                platform_state,
                pairing_pin,
                target_ssid.to_owned(),
                Zeroizing::new(target_password.to_owned()),
            )
            .await
            .map_err(join_error)?;
            let identity = parse_identity(&associated_ssid)?;
            if identity.ssid != associated_ssid
                || identity.psk != SoftApIdentity::psk_from_pin(pairing_pin)
            {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::PairingPinInvalid,
                    Some(WifiOnboardingErrorField::SoftApDevice),
                    true,
                ));
            }
            use crate::wifi::onboarding::{MobileWifiProvisioning, mobile_wifi_provisioning};
            if mobile_wifi_provisioning(&identity.ssid, None)
                != Some(MobileWifiProvisioning::Credentials)
            {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::MethodUnavailable,
                    Some(WifiOnboardingErrorField::Method),
                    false,
                ));
            }
            identity.display_name()
        }
        #[cfg(not(target_os = "ios"))]
        None => {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::MethodUnavailable,
                Some(WifiOnboardingErrorField::Method),
                false,
            ));
        }
    };
    let profile_id = profile_id_for_device_name(&device_display_name);
    onboarding_state.ensure_current(generation)?;

    // Wi-Fi 关联完成后，DHCP 可能还要数秒才能更新地址。等待新地址，确保鉴权走设备热点路由。
    wait_for_softap_control_interface(onboarding_state, generation).await?;

    let (mut session, device_session_id) = prepare_softap_provision_transaction(
        onboarding_state,
        generation,
        pairing_pin,
        target_ssid,
        target_password,
        profile_id,
    )
    .await
    .inspect_err(|error| {
        diagnostics::event(
            "ERROR",
            "softap.control_transaction.failed",
            &format!(
                "generation={generation} code={:?} field={:?} retryable={} elapsed_ms={}",
                error.code,
                error.field,
                error.retryable,
                started_at.elapsed().as_millis()
            ),
        );
    })?;

    if let Err(error) = session
        .trigger_wifi_provision_commit(onboarding_state, generation)
        .await
    {
        if onboarding_state.ensure_current(generation).is_err() {
            let _ = session.send_cancel(device_session_id, 1).await;
        }
        diagnostics::event(
            "ERROR",
            "softap.credentials.commit_trigger.failed",
            &format!(
                "generation={generation} device_session_id={device_session_id} code={:?} elapsed_ms={}",
                error.code,
                started_at.elapsed().as_millis()
            ),
        );
        return Err(error);
    }
    diagnostics::event(
        "INFO",
        "softap.credentials.commit_triggered",
        &format!("generation={generation} device_session_id={device_session_id}"),
    );
    drop(session);

    provisioning::restore_onboarding_network(platform_state)
        .await
        .map_err(|raw_error| {
            diagnostics::event(
                "ERROR",
                "softap.network_restore.failed",
                &format!(
                    "generation={generation} target_ssid={target_ssid:?} raw_error={raw_error:?}"
                ),
            );
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::NetworkRestoreFailed,
                Some(WifiOnboardingErrorField::Interface),
                true,
            )
        })?;
    diagnostics::event(
        "INFO",
        "softap.network_restore.succeeded",
        &format!("generation={generation} target_ssid={target_ssid:?}"),
    );
    onboarding_state.ensure_current(generation)?;
    onboarding_state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry)?;
    let result_deadline = std::time::Instant::now() + SOFTAP_TCP_WAIT;

    let discovery_interfaces =
        wait_for_result_discovery_interfaces(onboarding_state, generation, result_deadline).await?;
    diagnostics::event(
        "INFO",
        "softap.result_udp.discovery.started",
        &format!(
            "generation={generation} interfaces={:?} broadcasts={:?} port={DEVICE_TCP_PORT}",
            discovery_interfaces
                .iter()
                .map(|interface| interface.name.as_str())
                .collect::<Vec<_>>(),
            discovery_interfaces
                .iter()
                .map(|interface| interface.broadcast_address)
                .collect::<Vec<_>>()
        ),
    );
    let mut result_session = SoftApUdpSession::bind(
        discovery_interfaces
            .iter()
            .map(|interface| interface.broadcast_address),
        DEVICE_TCP_PORT,
        profile_id,
    )
    .await?;
    let remaining = result_deadline.saturating_duration_since(std::time::Instant::now());
    if remaining.is_zero() {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::TimedOut,
            None,
            true,
        ));
    }
    let discovered_session_id = result_session
        .begin_authenticated_session(onboarding_state, generation, pairing_pin, remaining)
        .await
        .map_err(map_broadcast_transport_error)?;
    if discovered_session_id != device_session_id {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        ));
    }
    let remaining = result_deadline.saturating_duration_since(std::time::Instant::now());
    if remaining.is_zero() {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::TimedOut,
            None,
            true,
        ));
    }
    let endpoint = result_session
        .wait_wifi_provision_result(onboarding_state, generation, device_session_id, remaining)
        .await
        .map_err(|error| match error {
            // 设备已回报终态（例如密码错误）时必须原样呈现，不能改写成策略提示。
            SoftApProvisionResultError::Definitive(error) => error,
            SoftApProvisionResultError::Transport(error) => map_broadcast_transport_error(error),
        })?;
    diagnostics::event(
        "INFO",
        "softap.credentials.provision.succeeded",
        &format!(
            "generation={generation} device_session_id={device_session_id} endpoint={}:{} elapsed_ms={}",
            endpoint.host,
            endpoint.port,
            started_at.elapsed().as_millis()
        ),
    );
    let network_recovery = WifiOnboardingNetworkRecovery::Restored;
    Ok(WifiOnboardingStartResultDto {
        wifi_password_saved: false,
        generation,
        method: WifiOnboardingMethod::Softap,
        endpoint,
        device_session_id: Some(device_session_id),
        advertised_name: device_display_name,
        source_peripheral_id: None,
        network_recovery,
    })
}

fn softap_control_interface_ready(interface: &interfaces::Ipv4Interface) -> bool {
    let address = interface.address.octets();
    interfaces::supports_directed_broadcast(interface)
        && interface.prefix_length == 24
        && address[..3] == [192, 168, 240]
        && (2..=254).contains(&address[3])
}

async fn wait_for_softap_control_interface(
    state: &WifiOnboardingState,
    generation: u64,
) -> Result<(), WifiOnboardingErrorDto> {
    let started = std::time::Instant::now();
    let deadline = started + SOFTAP_TCP_WAIT;
    loop {
        state.ensure_current(generation)?;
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
        state.ensure_current(generation)?;
        if let Some(interface) = interfaces
            .iter()
            .find(|item| softap_control_interface_ready(item))
        {
            diagnostics::event(
                "INFO",
                "softap.control_interface.ready",
                &format!(
                    "generation={generation} interface={} address={} elapsed_ms={}",
                    interface.name,
                    interface.address,
                    started.elapsed().as_millis()
                ),
            );
            return Ok(());
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            diagnostics::event(
                "ERROR",
                "softap.control_interface.timeout",
                &format!("generation={generation} interfaces={interfaces:?}"),
            );
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                Some(WifiOnboardingErrorField::Interface),
                true,
            ));
        }
        tokio::time::sleep(SOFTAP_RESULT_INTERFACE_POLL.min(remaining)).await;
    }
}

async fn wait_for_result_discovery_interfaces(
    state: &WifiOnboardingState,
    generation: u64,
    deadline: std::time::Instant,
) -> Result<Vec<interfaces::Ipv4Interface>, WifiOnboardingErrorDto> {
    let started_at = std::time::Instant::now();
    let mut wait_logged = false;
    loop {
        state.ensure_current(generation)?;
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
        match result_interface_poll(state, generation, interfaces, deadline) {
            Ok(ResultInterfacePoll::Ready(discovery_interfaces)) => {
                diagnostics::event(
                    "INFO",
                    "softap.result_udp.interfaces.ready",
                    &format!(
                        "generation={generation} elapsed_ms={} interfaces={:?}",
                        started_at.elapsed().as_millis(),
                        discovery_interfaces
                            .iter()
                            .map(|interface| interface.name.as_str())
                            .collect::<Vec<_>>()
                    ),
                );
                return Ok(discovery_interfaces);
            }
            Ok(ResultInterfacePoll::Wait(delay)) => {
                if !wait_logged {
                    diagnostics::event(
                        "INFO",
                        "softap.result_udp.interfaces.waiting",
                        &format!("generation={generation}"),
                    );
                    wait_logged = true;
                }
                tokio::time::sleep(delay).await;
            }
            Err(error) => {
                if error.code == WifiOnboardingErrorCode::TimedOut {
                    diagnostics::event(
                        "ERROR",
                        "softap.result_udp.interfaces.timeout",
                        &format!(
                            "generation={generation} elapsed_ms={}",
                            started_at.elapsed().as_millis()
                        ),
                    );
                }
                return Err(error);
            }
        }
    }
}

#[derive(Debug)]
enum ResultInterfacePoll {
    Ready(Vec<interfaces::Ipv4Interface>),
    Wait(Duration),
}

fn result_interface_poll(
    state: &WifiOnboardingState,
    generation: u64,
    interfaces: Vec<interfaces::Ipv4Interface>,
    deadline: std::time::Instant,
) -> Result<ResultInterfacePoll, WifiOnboardingErrorDto> {
    state.ensure_current(generation)?;
    let discovery_interfaces = interfaces
        .into_iter()
        .filter(interfaces::supports_directed_broadcast)
        .filter(|interface| {
            !interfaces::subnet_overlaps(
                interface.address,
                interface.prefix_length,
                SOFTAP_ADDRESS,
                24,
            )
            .unwrap_or(true)
        })
        .collect::<Vec<_>>();
    if !discovery_interfaces.is_empty() {
        return Ok(ResultInterfacePoll::Ready(discovery_interfaces));
    }
    let remaining = deadline.saturating_duration_since(std::time::Instant::now());
    if remaining.is_zero() {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::TimedOut,
            Some(WifiOnboardingErrorField::Interface),
            true,
        ));
    }
    Ok(ResultInterfacePoll::Wait(
        SOFTAP_RESULT_INTERFACE_POLL.min(remaining),
    ))
}

async fn ensure_no_softap_route_conflict(
    softap_ssid: Option<&str>,
) -> Result<(), WifiOnboardingErrorDto> {
    if let Some(softap_ssid) = softap_ssid
        && host::wifi::current_wifi_ssid_optional()
            .await
            .ok()
            .flatten()
            .as_deref()
            == Some(softap_ssid)
    {
        return Ok(());
    }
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
    let conflict = interfaces.iter().any(|interface| {
        interfaces::subnet_overlaps(
            interface.address,
            interface.prefix_length,
            SOFTAP_ADDRESS,
            24,
        )
        .unwrap_or(true)
    });
    if conflict {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::InterfaceUnavailable,
            Some(WifiOnboardingErrorField::SoftApDevice),
            false,
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_interface(
        name: &str,
        address: std::net::Ipv4Addr,
        prefix_length: u8,
    ) -> interfaces::Ipv4Interface {
        interfaces::Ipv4Interface {
            id: format!("{name}|{address}"),
            name: name.to_string(),
            address,
            prefix_length,
            broadcast_address: interfaces::broadcast_address(address, prefix_length).unwrap(),
            is_default: false,
        }
    }

    #[test]
    fn softap_control_waits_for_dhcp_instead_of_using_old_lan_address() {
        use std::net::Ipv4Addr;
        for (name, address, prefix) in [
            ("en0", Ipv4Addr::new(192, 168, 1, 109), 24),
            ("en0", Ipv4Addr::new(192, 168, 1, 109), 16),
            ("en0", Ipv4Addr::new(169, 254, 1, 2), 16),
            ("utun6", Ipv4Addr::new(192, 168, 240, 2), 24),
            ("en0", Ipv4Addr::new(192, 168, 240, 1), 24),
            ("en0", Ipv4Addr::new(192, 168, 240, 255), 24),
        ] {
            assert!(!softap_control_interface_ready(&test_interface(
                name, address, prefix
            )));
        }
        assert!(softap_control_interface_ready(&test_interface(
            "en0",
            Ipv4Addr::new(192, 168, 240, 2),
            24,
        )));
    }

    #[test]
    fn result_interface_waits_past_utun_until_wifi_ipv4_is_ready() {
        let tunnel = test_interface("utun9", std::net::Ipv4Addr::new(198, 18, 0, 1), 24);
        let stale_softap = test_interface("en0", std::net::Ipv4Addr::new(192, 168, 240, 20), 24);
        let wifi = test_interface("en0", std::net::Ipv4Addr::new(192, 168, 1, 6), 24);
        let state = WifiOnboardingState::default();
        state.prepare(11, WifiOnboardingMethod::Softap).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(1);

        let waiting =
            result_interface_poll(&state, 11, vec![tunnel, stale_softap], deadline).unwrap();
        assert!(matches!(waiting, ResultInterfacePoll::Wait(_)));

        let ResultInterfacePoll::Ready(interfaces) =
            result_interface_poll(&state, 11, vec![wifi], deadline).unwrap()
        else {
            panic!("restored WiFi IPv4 interface should be ready");
        };
        assert_eq!(interfaces.len(), 1);
        assert_eq!(interfaces[0].name, "en0");
        assert_eq!(
            interfaces[0].broadcast_address,
            std::net::Ipv4Addr::new(192, 168, 1, 255)
        );
    }

    #[test]
    fn result_interface_wait_is_bounded_by_the_result_deadline() {
        let tunnel = test_interface("utun9", std::net::Ipv4Addr::new(198, 18, 0, 1), 24);
        let state = WifiOnboardingState::default();
        state.prepare(12, WifiOnboardingMethod::Softap).unwrap();

        let error =
            result_interface_poll(&state, 12, vec![tunnel], std::time::Instant::now()).unwrap_err();

        assert_eq!(error.code, WifiOnboardingErrorCode::TimedOut);
        assert_eq!(error.field, Some(WifiOnboardingErrorField::Interface));
    }

    #[test]
    fn result_interface_wait_observes_generation_cancellation_after_probe() {
        let wifi = test_interface("en0", std::net::Ipv4Addr::new(192, 168, 1, 6), 24);
        let state = WifiOnboardingState::default();
        state.prepare(13, WifiOnboardingMethod::Softap).unwrap();
        state.invalidate(13).unwrap();

        let error = result_interface_poll(
            &state,
            13,
            vec![wifi],
            std::time::Instant::now() + Duration::from_secs(1),
        )
        .unwrap_err();

        assert_eq!(error, WifiOnboardingErrorDto::cancelled());
    }
}

#[cfg(test)]
mod injection_profile_tests {
    #[test]
    fn all_syringe_models_use_the_injection_profile() {
        for name in [
            "TS-1002AH12345678",
            "TS-1002BH12345678",
            "TS-1002CH12345678-SETUP",
        ] {
            assert_eq!(
                super::profile_id_for_device_name(name),
                smartlink_protocol::common::INJECTION_PROFILE_ID
            );
        }
    }
}
