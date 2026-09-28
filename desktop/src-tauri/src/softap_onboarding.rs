//! SoftAP onboarding for the per-device product-number identity.

use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use crate::{
    host_wifi, network_interfaces,
    softap_identity::SoftApIdentity,
    softap_transport::{SoftApProvisionResultError, SoftApTcpSession, SoftApUdpSession},
    wifi_onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingGenerationRequest, WifiOnboardingMethod, WifiOnboardingNetworkRecovery,
        WifiOnboardingPhase, WifiOnboardingStartResultDto, WifiOnboardingState,
    },
    wifi_provisioning,
};

const SOFTAP_ADDRESS: std::net::Ipv4Addr = std::net::Ipv4Addr::new(192, 168, 240, 1);
const DEVICE_TCP_PORT: u16 = 18_080;
const SOFTAP_TCP_WAIT: Duration = Duration::from_secs(20);
const SOFTAP_TCP_ATTEMPT_WAIT: Duration = Duration::from_secs(2);
const SOFTAP_TCP_SESSION_RETRY_DELAY: Duration = Duration::from_millis(500);
const SOFTAP_RESULT_INTERFACE_POLL: Duration = Duration::from_millis(200);
/*
 * Slave 在尚未绑定客户端时每 200 ms 用 AT+SOCKET? 补偿可能丢失的 SocketSeed。
 * 首帧至少覆盖四个对账周期，避免 TCP 已握手但 seed 尚未发布时丢弃 AuthRequest。
 */
const SOFTAP_TCP_SEED_SETTLE: Duration = Duration::from_secs(1);
const SOFTAP_SCAN_TIMEOUT: Duration = Duration::from_secs(15);
static PLATFORM_SCAN_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Eq)]
enum SoftApScanFailure {
    Busy,
    Cancelled,
    Interface(String),
    Internal(String),
}

struct PlatformScanPermit;

impl PlatformScanPermit {
    fn try_acquire() -> Result<Self, SoftApScanFailure> {
        PLATFORM_SCAN_ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Self)
            .map_err(|_| SoftApScanFailure::Busy)
    }
}

impl Drop for PlatformScanPermit {
    fn drop(&mut self) {
        PLATFORM_SCAN_ACTIVE.store(false, Ordering::Release);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftApCandidateDto {
    pub id: String,
    pub ssid: String,
    pub display_name: String,
    pub product_suffix: String,
    pub rssi: i32,
}

pub(crate) struct SoftApOnboardingRequest<'a> {
    pub generation: u64,
    pub soft_ap_ssid: &'a str,
    pub pairing_pin: &'a str,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScannedNetwork {
    ssid: String,
    rssi: i32,
}

#[derive(Clone, Copy)]
struct SoftApControlEndpoint {
    host: std::net::Ipv4Addr,
    port: u16,
    total_wait: Duration,
    seed_settle: Duration,
}

#[tauri::command]
pub async fn wifi_onboarding_softap_scan(
    app: AppHandle,
    state: State<'_, WifiOnboardingState>,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<SoftApCandidateDto>, WifiOnboardingErrorDto> {
    crate::diagnostic_log::operation(
        "wifi_onboarding_softap_scan",
        diagnostic_context,
        false,
        async {
            let scan_started = std::time::Instant::now();
            crate::diagnostic_log::event(
                "INFO",
                "softap.scan.started",
                &format!("generation={}", request.generation),
            );
            state.prepare_scan(request.generation, WifiOnboardingMethod::Softap)?;
            let _operation = state.try_operation()?;
            state.set_phase(request.generation, WifiOnboardingPhase::Preparing)?;
            let scan_result = tokio::time::timeout(SOFTAP_SCAN_TIMEOUT, async {
                host_wifi::ensure_wifi_info_access(&app)
                    .await
                    .map_err(|error| SoftApScanFailure::Interface(error.to_string()))?;
                state
                    .ensure_current(request.generation)
                    .map_err(|_| SoftApScanFailure::Cancelled)?;
                let permit = PlatformScanPermit::try_acquire()?;
                tokio::task::spawn_blocking(move || {
                    let _permit = permit;
                    platform_scan_softaps().map_err(SoftApScanFailure::Interface)
                })
                .await
                .map_err(|error| SoftApScanFailure::Internal(error.to_string()))?
            })
            .await;
            let networks = match scan_result {
                Err(_) => Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::TimedOut,
                    Some(WifiOnboardingErrorField::Timeout),
                    true,
                )),
                Ok(Err(SoftApScanFailure::Busy)) => Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::OperationBusy,
                    Some(WifiOnboardingErrorField::Method),
                    true,
                )),
                Ok(Err(SoftApScanFailure::Cancelled)) => Err(WifiOnboardingErrorDto::cancelled()),
                Ok(Err(SoftApScanFailure::Interface(raw_error))) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.scan.interface_failed",
                        &format!("generation={} raw_error={raw_error:?}", request.generation),
                    );
                    Err(softap_scan_interface_error(&raw_error))
                }
                Ok(Err(SoftApScanFailure::Internal(raw_error))) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.scan.internal_failed",
                        &format!("generation={} raw_error={raw_error:?}", request.generation),
                    );
                    Err(WifiOnboardingErrorDto::internal())
                }
                Ok(Ok(networks)) => Ok(networks),
            };
            let networks = match networks {
                Ok(networks) => networks,
                Err(error) => {
                    let _ = state.finish(request.generation);
                    return Err(error);
                }
            };
            state.ensure_current(request.generation)?;
            state.set_phase(request.generation, WifiOnboardingPhase::WaitingForUserInput)?;
            let candidates = normalize_softaps(networks);
            let visible = candidates
                .iter()
                .map(|candidate| format!("{:?}@{}dBm", candidate.ssid, candidate.rssi))
                .collect::<Vec<_>>()
                .join(",");
            crate::diagnostic_log::event(
                "INFO",
                "softap.scan.completed",
                &format!(
                    "generation={} elapsed_ms={} candidate_count={} candidates=[{visible}]",
                    request.generation,
                    scan_started.elapsed().as_millis(),
                    candidates.len()
                ),
            );
            Ok(candidates)
        },
    )
    .await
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
    match network_interfaces::broadcast_reply_blocked() {
        Some(true) => {
            crate::diagnostic_log::event(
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

/// 把平台扫描失败折叠成面向用户的错误码；Windows 的位置权限拒绝必须独立呈现。
fn softap_scan_interface_error(raw_error: &str) -> WifiOnboardingErrorDto {
    if host_wifi::is_wlan_access_denied(raw_error) {
        return WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::WlanAccessDenied,
            Some(WifiOnboardingErrorField::Interface),
            true,
        );
    }
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::InterfaceUnavailable,
        Some(WifiOnboardingErrorField::Interface),
        true,
    )
}

pub async fn run_softap_onboarding(
    app: &AppHandle,
    onboarding_state: &WifiOnboardingState,
    platform_state: &wifi_provisioning::WifiProvisioningState,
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
    crate::diagnostic_log::event(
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
    let wifi_available = tokio::task::spawn_blocking(network_interfaces::wifi_adapter_available)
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
    let identity = SoftApIdentity::from_ssid(soft_ap_ssid).map_err(|_| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        )
    })?;
    let softap_ssid = identity.ssid.clone();
    let device_display_name = identity.display_name();
    let profile_id = profile_id_for_device_name(&device_display_name);
    host_wifi::ensure_wifi_info_access(app)
        .await
        .map_err(|raw_error| {
            crate::diagnostic_log::event(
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
    ensure_no_softap_route_conflict(app, &softap_ssid).await?;
    onboarding_state.ensure_current(generation)?;

    wifi_provisioning::join_softap_with_password(
        app,
        platform_state,
        softap_ssid.clone(),
        identity.psk,
        target_ssid.to_owned(),
        Zeroizing::new(target_password.to_owned()),
    )
    .await
    .map_err(|raw_error| {
        crate::diagnostic_log::event(
            "ERROR",
            "softap.join.failed",
            &format!("generation={generation} softap_ssid={softap_ssid:?} raw_error={raw_error:?}"),
        );
        if wifi_provisioning::network_restore_pending(platform_state) {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::NetworkRestoreFailed, None, true)
        } else {
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::SoftApJoinFailed,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            )
        }
    })?;
    onboarding_state.ensure_current(generation)?;

    // Association can finish several seconds before DHCP replaces the old address.
    // Do not send authentication over the previous network's route to the AP.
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
        crate::diagnostic_log::event(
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
        crate::diagnostic_log::event(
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
    crate::diagnostic_log::event(
        "INFO",
        "softap.credentials.commit_triggered",
        &format!("generation={generation} device_session_id={device_session_id}"),
    );
    drop(session);

    wifi_provisioning::restore_onboarding_network(platform_state)
        .await
        .map_err(|raw_error| {
            crate::diagnostic_log::event(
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
    crate::diagnostic_log::event(
        "INFO",
        "softap.network_restore.succeeded",
        &format!("generation={generation} target_ssid={target_ssid:?}"),
    );
    onboarding_state.ensure_current(generation)?;
    onboarding_state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry)?;
    let result_deadline = std::time::Instant::now() + SOFTAP_TCP_WAIT;

    let discovery_interfaces =
        wait_for_result_discovery_interfaces(onboarding_state, generation, result_deadline).await?;
    crate::diagnostic_log::event(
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
    crate::diagnostic_log::event(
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
        generation,
        method: WifiOnboardingMethod::Softap,
        endpoint,
        device_session_id: Some(device_session_id),
        advertised_name: device_display_name,
        source_peripheral_id: None,
        network_recovery,
    })
}

fn softap_control_interface_ready(interface: &network_interfaces::Ipv4Interface) -> bool {
    let address = interface.address.octets();
    network_interfaces::supports_directed_broadcast(interface)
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
        let interfaces = tokio::task::spawn_blocking(network_interfaces::enumerate_ipv4_interfaces)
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
            crate::diagnostic_log::event(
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
            crate::diagnostic_log::event(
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
) -> Result<Vec<network_interfaces::Ipv4Interface>, WifiOnboardingErrorDto> {
    let started_at = std::time::Instant::now();
    let mut wait_logged = false;
    loop {
        state.ensure_current(generation)?;
        let interfaces = tokio::task::spawn_blocking(network_interfaces::enumerate_ipv4_interfaces)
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
                crate::diagnostic_log::event(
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
                    crate::diagnostic_log::event(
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
                    crate::diagnostic_log::event(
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
    Ready(Vec<network_interfaces::Ipv4Interface>),
    Wait(Duration),
}

fn result_interface_poll(
    state: &WifiOnboardingState,
    generation: u64,
    interfaces: Vec<network_interfaces::Ipv4Interface>,
    deadline: std::time::Instant,
) -> Result<ResultInterfacePoll, WifiOnboardingErrorDto> {
    state.ensure_current(generation)?;
    let discovery_interfaces = interfaces
        .into_iter()
        .filter(network_interfaces::supports_directed_broadcast)
        .filter(|interface| {
            !network_interfaces::subnet_overlaps(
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

/// 在触发 WJAP 前完成可恢复的鉴权、凭据上传和第一阶段 COMMIT。
///
/// 2939 的 AP、TCP server 与派生 seed 生命周期并非原子切换。TCP 写入成功也只
/// 代表数据进入主机缓冲区；若 BEGIN/CHUNK/COMMIT 响应在链路稳定前丢失，则重新
/// 建连、重新鉴权并从 BEGIN 幂等重放。第一阶段 COMMIT 获得 ACK 后才返回，确保
/// 后续触发 WJAP 时设备已经完整接收凭据。
async fn prepare_softap_provision_transaction(
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    target_ssid: &str,
    target_password: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    prepare_softap_provision_transaction_at(
        SoftApControlEndpoint {
            host: SOFTAP_ADDRESS,
            port: DEVICE_TCP_PORT,
            total_wait: SOFTAP_TCP_WAIT,
            seed_settle: SOFTAP_TCP_SEED_SETTLE,
        },
        state,
        generation,
        pairing_pin,
        target_ssid,
        target_password,
        profile_id,
    )
    .await
}

async fn prepare_softap_provision_transaction_at(
    endpoint: SoftApControlEndpoint,
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    target_ssid: &str,
    target_password: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    let deadline = std::time::Instant::now() + endpoint.total_wait;
    let started_at = std::time::Instant::now();
    let mut attempt = 0u32;
    let mut expected_session_id = None;

    crate::diagnostic_log::event(
        "INFO",
        "softap.control_tcp.connecting",
        &format!(
            "generation={generation} endpoint={}:{} wait_ms={}",
            endpoint.host,
            endpoint.port,
            endpoint.total_wait.as_millis()
        ),
    );

    loop {
        attempt = attempt.saturating_add(1);
        state.ensure_current(generation)?;
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                None,
                true,
            ));
        }

        let (mut session, session_id) = connect_and_authenticate_softap_at(
            SoftApControlEndpoint {
                total_wait: remaining,
                ..endpoint
            },
            state,
            generation,
            pairing_pin,
            profile_id,
        )
        .await?;
        if expected_session_id.is_some_and(|expected| expected != session_id) {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            ));
        }
        expected_session_id = Some(session_id);
        if let Err(error) = state.set_device_session(generation, session_id) {
            let _ = session.send_cancel(session_id, 1).await;
            return Err(error);
        }
        crate::diagnostic_log::event(
            "INFO",
            "softap.authentication.succeeded",
            &format!(
                "generation={generation} device_session_id={session_id} transaction_attempt={attempt}"
            ),
        );

        let upload_result = session
            .upload_wifi_credentials(state, generation, session_id, target_ssid, target_password)
            .await;
        if let Err(error) = upload_result {
            if state.ensure_current(generation).is_err() {
                let _ = session.send_cancel(session_id, 1).await;
                return Err(error);
            }
            crate::diagnostic_log::event(
                "WARN",
                "softap.credentials.transaction.retry",
                &format!(
                    "generation={generation} device_session_id={session_id} attempt={attempt} stage=upload code={:?} elapsed_ms={}",
                    error.code,
                    started_at.elapsed().as_millis()
                ),
            );
            if !softap_session_transport_retryable(error.code)
                || std::time::Instant::now() >= deadline
            {
                return Err(error);
            }
            drop(session);
            tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            continue;
        }

        match session.arm_wifi_provision_commit(state, generation).await {
            Ok(()) => {
                crate::diagnostic_log::event(
                    "INFO",
                    "softap.credentials.commit_armed",
                    &format!(
                        "generation={generation} device_session_id={session_id} transaction_attempt={attempt}"
                    ),
                );
                return Ok((session, session_id));
            }
            Err(error) => {
                if state.ensure_current(generation).is_err() {
                    let _ = session.send_cancel(session_id, 1).await;
                    return Err(error);
                }
                crate::diagnostic_log::event(
                    "WARN",
                    "softap.credentials.transaction.retry",
                    &format!(
                        "generation={generation} device_session_id={session_id} attempt={attempt} stage=commit_arm code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                if !softap_session_transport_retryable(error.code)
                    || std::time::Instant::now() >= deadline
                {
                    return Err(error);
                }
                drop(session);
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            }
        }
    }
}

/// 将 SoftAP TCP 建连与一轮应用鉴权视为同一个可恢复步骤。
///
/// TCP 三次握手可能已经完成，但 2939 尚未把派生 seed 发布到 UART。仅对这种
/// 传输错误/超时重新建连；PIN 错误、锁定、协议错误和取消都立即返回。
async fn connect_and_authenticate_softap_at(
    endpoint: SoftApControlEndpoint,
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    let deadline = std::time::Instant::now() + endpoint.total_wait;
    let started_at = std::time::Instant::now();
    let mut attempt = 0u32;

    loop {
        attempt = attempt.saturating_add(1);
        state.ensure_current(generation)?;
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNetworkUnreachable,
                None,
                true,
            ));
        }
        let connect_wait = remaining.min(SOFTAP_TCP_ATTEMPT_WAIT);
        let session = SoftApTcpSession::connect(
            endpoint.host,
            endpoint.port,
            state,
            generation,
            connect_wait,
            profile_id,
        )
        .await;
        let mut session = match session {
            Ok(session) => session,
            Err(error)
                if softap_session_transport_retryable(error.code)
                    && std::time::Instant::now() < deadline =>
            {
                crate::diagnostic_log::event(
                    "WARN",
                    "softap.control_session.connect.retry",
                    &format!(
                        "generation={generation} attempt={attempt} code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
                continue;
            }
            Err(error) => return Err(error),
        };

        // TCP listen 建连成功不等于 2939 已经把派生 seed 发布到 UART。
        // 给 Slave 的 SoftAP 专用 SOCKET? 对账一个周期，避免首个鉴权帧早于 seed。
        tokio::time::sleep(endpoint.seed_settle).await;
        state.ensure_current(generation)?;

        match session
            .begin_authenticated_session(state, generation, pairing_pin)
            .await
        {
            Ok(session_id) => return Ok((session, session_id)),
            Err(error)
                if softap_session_transport_retryable(error.code)
                    && std::time::Instant::now() < deadline =>
            {
                crate::diagnostic_log::event(
                    "WARN",
                    "softap.control_session.authentication.retry",
                    &format!(
                        "generation={generation} attempt={attempt} code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                drop(session);
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            }
            Err(error) => return Err(error),
        }
    }
}

const fn softap_session_transport_retryable(code: WifiOnboardingErrorCode) -> bool {
    matches!(
        code,
        WifiOnboardingErrorCode::DeviceNetworkUnreachable | WifiOnboardingErrorCode::TimedOut
    )
}

async fn ensure_no_softap_route_conflict(
    app: &AppHandle,
    softap_ssid: &str,
) -> Result<(), WifiOnboardingErrorDto> {
    if host_wifi::current_wifi_ssid_optional(app)
        .await
        .ok()
        .flatten()
        .as_deref()
        == Some(softap_ssid)
    {
        return Ok(());
    }
    let interfaces = tokio::task::spawn_blocking(network_interfaces::enumerate_ipv4_interfaces)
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
        network_interfaces::subnet_overlaps(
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

pub fn parse_softap_product_suffix(ssid: &str) -> Option<&str> {
    let identity = SoftApIdentity::from_ssid(ssid).ok()?;
    let suffix_len = identity.product_suffix.len();
    Some(&ssid[ssid.len() - 6 - suffix_len..ssid.len() - 6])
}

fn profile_id_for_device_name(name: &str) -> u16 {
    crate::device_protocol::profile_id_for_device_name(name)
}

fn normalize_softaps(
    networks: impl IntoIterator<Item = ScannedNetwork>,
) -> Vec<SoftApCandidateDto> {
    let mut networks = networks
        .into_iter()
        .filter_map(|network| {
            let identity = SoftApIdentity::from_ssid(&network.ssid).ok()?;
            let suffix_text = identity.product_suffix.clone();
            Some(SoftApCandidateDto {
                id: network.ssid.clone(),
                ssid: network.ssid,
                display_name: identity.display_name(),
                product_suffix: suffix_text,
                rssi: network.rssi,
            })
        })
        .collect::<Vec<_>>();
    networks.sort_by(|left, right| {
        left.ssid
            .cmp(&right.ssid)
            .then_with(|| right.rssi.cmp(&left.rssi))
    });

    let mut normalized: Vec<SoftApCandidateDto> = Vec::with_capacity(networks.len());
    for network in networks {
        if normalized
            .last()
            .is_none_or(|previous| previous.ssid != network.ssid)
        {
            normalized.push(network);
        }
    }
    normalized.sort_by(|left, right| {
        right
            .rssi
            .cmp(&left.rssi)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    normalized
}

#[cfg(target_os = "macos")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let networks = unsafe { interface.scanForNetworksWithSSID_error(None) }
        .map_err(|error| format!("macOS CoreWLAN scanForNetworksWithSSID error: {error:?}"))?;
    Ok(networks
        .iter()
        .filter_map(|network| {
            Some(ScannedNetwork {
                ssid: unsafe { network.ssid() }?.to_string(),
                rssi: unsafe { network.rssiValue() } as i32,
            })
        })
        .collect())
}

#[cfg(target_os = "linux")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    crate::network_manager::scan().map(|networks| {
        networks
            .into_iter()
            .map(|network| ScannedNetwork {
                ssid: network.ssid,
                rssi: network.rssi,
            })
            .collect()
    })
}

#[cfg(target_os = "windows")]
mod windows_wlan {
    use std::{ffi::c_void, ptr, slice, time::Duration};

    use windows_sys::Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_AVAILABLE_NETWORK_LIST, WLAN_INTERFACE_INFO,
            WLAN_INTERFACE_INFO_LIST, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
            WlanGetAvailableNetworkList, WlanOpenHandle, WlanScan,
        },
    };

    use super::ScannedNetwork;

    const ERROR_SUCCESS: u32 = 0;

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                WlanCloseHandle(self.0, ptr::null());
            }
        }
    }

    struct WlanMemory(*mut c_void);

    impl Drop for WlanMemory {
        fn drop(&mut self) {
            unsafe {
                WlanFreeMemory(self.0);
            }
        }
    }

    fn open() -> Result<Handle, String> {
        let mut negotiated = 0;
        let mut handle = ptr::null_mut();
        let code = unsafe {
            WlanOpenHandle(
                WLAN_API_VERSION_2_0,
                ptr::null(),
                &mut negotiated,
                &mut handle,
            )
        };
        if code != ERROR_SUCCESS {
            return Err("无法打开 Windows WiFi 服务".to_string());
        }
        Ok(Handle(handle))
    }

    fn interfaces(handle: &Handle) -> Result<Vec<WLAN_INTERFACE_INFO>, String> {
        let mut list = ptr::null_mut::<WLAN_INTERFACE_INFO_LIST>();
        let code = unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut list) };
        if code != ERROR_SUCCESS || list.is_null() {
            return Err("无法枚举 Windows WiFi 接口".to_string());
        }
        let memory = WlanMemory(list.cast());
        let list = unsafe { &*list };
        let result = unsafe {
            slice::from_raw_parts(list.InterfaceInfo.as_ptr(), list.dwNumberOfItems as usize)
        }
        .to_vec();
        drop(memory);
        Ok(result)
    }

    fn ssid(value: &windows_sys::Win32::NetworkManagement::WiFi::DOT11_SSID) -> Option<String> {
        let length = usize::try_from(value.uSSIDLength).ok()?;
        let bytes = value.ucSSID.get(..length)?;
        std::str::from_utf8(bytes).ok().map(str::to_string)
    }

    pub(super) fn scan() -> Result<Vec<ScannedNetwork>, String> {
        let handle = open()?;
        let interfaces = interfaces(&handle)?;
        if interfaces.is_empty() {
            return Err("Windows 未找到 WiFi 网络接口".to_string());
        }

        let mut scan_started = false;
        let mut access_denied = false;
        for interface in &interfaces {
            let code = unsafe {
                WlanScan(
                    handle.0,
                    &interface.InterfaceGuid,
                    ptr::null(),
                    ptr::null(),
                    ptr::null(),
                )
            };
            scan_started |= code == ERROR_SUCCESS;
            access_denied |= code == ERROR_ACCESS_DENIED;
        }
        if access_denied {
            return Err(crate::host_wifi::wlan_access_denied_error());
        }
        if !scan_started {
            return Err("启动 Windows WiFi 扫描失败".to_string());
        }
        std::thread::sleep(Duration::from_millis(1500));

        let mut networks = Vec::new();
        let mut list_succeeded = false;
        for interface in interfaces {
            let mut list = ptr::null_mut::<WLAN_AVAILABLE_NETWORK_LIST>();
            let code = unsafe {
                WlanGetAvailableNetworkList(
                    handle.0,
                    &interface.InterfaceGuid,
                    0,
                    ptr::null(),
                    &mut list,
                )
            };
            if code == ERROR_ACCESS_DENIED {
                return Err(crate::host_wifi::wlan_access_denied_error());
            }
            if code != ERROR_SUCCESS || list.is_null() {
                continue;
            }
            list_succeeded = true;
            let memory = WlanMemory(list.cast());
            let list = unsafe { &*list };
            for network in unsafe {
                slice::from_raw_parts(list.Network.as_ptr(), list.dwNumberOfItems as usize)
            } {
                if let Some(ssid) = ssid(&network.dot11Ssid) {
                    networks.push(ScannedNetwork {
                        ssid,
                        rssi: (network.wlanSignalQuality.min(100) as i32 / 2) - 100,
                    });
                }
            }
            drop(memory);
        }
        if !list_succeeded {
            return Err("读取 Windows WiFi 扫描结果失败".to_string());
        }
        Ok(networks)
    }
}

#[cfg(target_os = "windows")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    windows_wlan::scan()
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    Err("当前系统不支持设备热点扫描".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_interface(
        name: &str,
        address: std::net::Ipv4Addr,
        prefix_length: u8,
    ) -> network_interfaces::Ipv4Interface {
        network_interfaces::Ipv4Interface {
            id: format!("{name}|{address}"),
            name: name.to_string(),
            address,
            prefix_length,
            broadcast_address: network_interfaces::broadcast_address(address, prefix_length)
                .unwrap(),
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

    async fn read_test_frame(stream: &mut tokio::net::TcpStream) -> crate::cpr_protocol::CprFrame {
        use tokio::io::AsyncReadExt as _;

        let mut parser = crate::wifi_envelope::WifiEnvelopeParser::new();
        let mut bytes = [0u8; 256];
        loop {
            let length = stream.read(&mut bytes).await.unwrap();
            assert_ne!(length, 0, "test peer closed before a complete request");
            if let Some(decoded) = parser.push_bytes(&bytes[..length]).into_iter().next() {
                let frame = decoded.unwrap();
                return crate::cpr_protocol::CprFrame::try_from(&frame).unwrap();
            }
        }
    }

    async fn write_test_frame(
        stream: &mut tokio::net::TcpStream,
        frame: crate::cpr_protocol::CprFrame,
    ) {
        use tokio::io::AsyncWriteExt as _;

        let encoded = crate::wifi_envelope::encode_wifi_envelope(&frame.encode());
        stream.write_all(&encoded).await.unwrap();
    }

    #[test]
    fn platform_scan_permit_prevents_overlapping_native_scans() {
        let permit = PlatformScanPermit::try_acquire().unwrap();
        assert_eq!(
            PlatformScanPermit::try_acquire().err(),
            Some(SoftApScanFailure::Busy)
        );
        drop(permit);
        assert!(PlatformScanPermit::try_acquire().is_ok());
    }

    #[test]
    fn parser_accepts_numbered_and_unnumbered_product_setup_ssids() {
        assert_eq!(
            parse_softap_product_suffix("TS-3003E12345678-SETUP"),
            Some("12345678")
        );
        assert_eq!(parse_softap_product_suffix("TS-5000X-SETUP"), Some(""));
        assert_eq!(
            parse_softap_product_suffix("TS-5000X87654321-SETUP"),
            Some("87654321")
        );
        assert_eq!(
            parse_softap_product_suffix("TS-3003EA1B2C3-SETUP"),
            Some("")
        );
        assert!(parse_softap_product_suffix("OTHER-SETUP").is_none());
        assert!(parse_softap_product_suffix("TS-3003E12345678").is_none());
    }

    #[test]
    fn normalization_rejects_duplicate_product_hotspots() {
        let networks = normalize_softaps([
            ScannedNetwork {
                ssid: "TS-3003E12345678-SETUP".to_string(),
                rssi: -70,
            },
            ScannedNetwork {
                ssid: "TS-3003E12345678-SETUP".to_string(),
                rssi: -45,
            },
        ]);

        assert_eq!(networks.len(), 1);
        assert_eq!(networks[0].ssid, "TS-3003E12345678-SETUP");
        assert_eq!(networks[0].product_suffix, "12345678");
    }

    #[test]
    fn normalization_exposes_only_the_product_identity() {
        let networks = normalize_softaps([ScannedNetwork {
            ssid: "TS-3003E12345678-SETUP".to_string(),
            rssi: -45,
        }]);

        assert_eq!(
            networks,
            [SoftApCandidateDto {
                id: "TS-3003E12345678-SETUP".to_string(),
                ssid: "TS-3003E12345678-SETUP".to_string(),
                display_name: "TS-3003E12345678".to_string(),
                product_suffix: "12345678".to_string(),
                rssi: -45,
            },]
        );
    }

    #[test]
    fn normalization_requires_a_real_visible_hotspot() {
        assert!(normalize_softaps([]).is_empty());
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

    #[test]
    fn softap_session_retries_only_transport_failures() {
        assert!(softap_session_transport_retryable(
            WifiOnboardingErrorCode::DeviceNetworkUnreachable
        ));
        assert!(softap_session_transport_retryable(
            WifiOnboardingErrorCode::TimedOut
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::PairingPinInvalid
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::PairingPinLocked
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::Internal
        ));
    }

    #[test]
    fn softap_session_reconnects_after_first_tcp_peer_returns_eof() {
        for profile_id in [1, 2, 3] {
            tauri::async_runtime::block_on(async {
                use crate::cpr_protocol::{CprFrame, FrameType};

                let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                    .await
                    .unwrap();
                let port = listener.local_addr().unwrap().port();
                let server = tauri::async_runtime::spawn(async move {
                    let (first, _) = listener.accept().await.unwrap();
                    drop(first);

                    let (mut second, _) = listener.accept().await.unwrap();
                    let auth = read_test_frame(&mut second).await;
                    assert_eq!(auth.profile_id(), profile_id);
                    assert_eq!(auth.frame_type(), FrameType::AuthRequest);
                    write_test_frame(
                        &mut second,
                        CprFrame::new_for_profile(
                            profile_id,
                            FrameType::AuthResult,
                            auth.seq(),
                            &[0],
                        )
                        .unwrap(),
                    )
                    .await;

                    let begin = read_test_frame(&mut second).await;
                    assert_eq!(begin.profile_id(), profile_id);
                    assert_eq!(begin.frame_type(), FrameType::SetupAuthBegin);
                    let mut challenge = [0u8; 26];
                    challenge[..4].copy_from_slice(&0x1234_5678_u32.to_le_bytes());
                    challenge[4..20].fill(0xA5);
                    challenge[20..26].copy_from_slice(&[0x02, 0x11, 0x22, 0x33, 0x44, 0x55]);
                    write_test_frame(
                        &mut second,
                        CprFrame::new_for_profile(
                            profile_id,
                            FrameType::SetupAuthChallenge,
                            begin.seq(),
                            &challenge,
                        )
                        .unwrap(),
                    )
                    .await;
                });

                let state = WifiOnboardingState::default();
                state.prepare(7, WifiOnboardingMethod::Softap).unwrap();
                let (_session, session_id) = connect_and_authenticate_softap_at(
                    SoftApControlEndpoint {
                        host: std::net::Ipv4Addr::LOCALHOST,
                        port,
                        total_wait: Duration::from_secs(3),
                        seed_settle: Duration::from_millis(10),
                    },
                    &state,
                    7,
                    "123456",
                    profile_id,
                )
                .await
                .unwrap();

                assert_eq!(session_id, 0x1234_5678);
                server.await.unwrap();
            });
        }
    }

    #[test]
    fn softap_transaction_reconnects_and_replays_credentials_after_upload_timeout() {
        for profile_id in [1, 2, 3] {
            tauri::async_runtime::block_on(async {
                use crate::cpr_protocol::{CprFrame, FrameType};

                let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                    .await
                    .unwrap();
                let port = listener.local_addr().unwrap().port();
                let server = tauri::async_runtime::spawn(async move {
                    let (mut first, _) = listener.accept().await.unwrap();
                    respond_to_test_authentication(&mut first, 0x1234_5678, profile_id).await;
                    let lost_begin = read_test_frame(&mut first).await;
                    assert_eq!(lost_begin.profile_id(), profile_id);
                    assert_eq!(lost_begin.frame_type(), FrameType::WifiProvisionBegin);
                    /* SoftAP 直接响应超时为 3 秒；保持首连接略长于该窗口。 */
                    tokio::time::sleep(Duration::from_millis(3_100)).await;
                    drop(first);

                    let (mut second, _) = listener.accept().await.unwrap();
                    respond_to_test_authentication(&mut second, 0x1234_5678, profile_id).await;
                    let begin = read_test_frame(&mut second).await;
                    assert_eq!(begin.profile_id(), profile_id);
                    assert_eq!(begin.frame_type(), FrameType::WifiProvisionBegin);
                    write_test_frame(
                        &mut second,
                        CprFrame::new_for_profile(profile_id, FrameType::Ack, begin.seq(), &[])
                            .unwrap(),
                    )
                    .await;
                    let chunk = read_test_frame(&mut second).await;
                    assert_eq!(chunk.profile_id(), profile_id);
                    assert_eq!(chunk.frame_type(), FrameType::WifiProvisionChunk);
                    write_test_frame(
                        &mut second,
                        CprFrame::new_for_profile(profile_id, FrameType::Ack, chunk.seq(), &[])
                            .unwrap(),
                    )
                    .await;
                    let commit = read_test_frame(&mut second).await;
                    assert_eq!(commit.profile_id(), profile_id);
                    assert_eq!(commit.frame_type(), FrameType::WifiProvisionCommit);
                    write_test_frame(
                        &mut second,
                        CprFrame::new_for_profile(profile_id, FrameType::Ack, commit.seq(), &[])
                            .unwrap(),
                    )
                    .await;
                });

                let state = WifiOnboardingState::default();
                state.prepare(9, WifiOnboardingMethod::Softap).unwrap();
                let (session, session_id) = prepare_softap_provision_transaction_at(
                    SoftApControlEndpoint {
                        host: std::net::Ipv4Addr::LOCALHOST,
                        port,
                        total_wait: Duration::from_secs(8),
                        seed_settle: Duration::from_millis(10),
                    },
                    &state,
                    9,
                    "123456",
                    "iPhone",
                    "password",
                    profile_id,
                )
                .await
                .unwrap();

                assert_eq!(session_id, 0x1234_5678);
                drop(session);
                server.await.unwrap();
            });
        }
    }

    async fn respond_to_test_authentication(
        stream: &mut tokio::net::TcpStream,
        session_id: u32,
        profile_id: u16,
    ) {
        use crate::cpr_protocol::{CprFrame, FrameType};

        let auth = read_test_frame(stream).await;
        assert_eq!(auth.profile_id(), profile_id);
        assert_eq!(auth.frame_type(), FrameType::AuthRequest);
        write_test_frame(
            stream,
            CprFrame::new_for_profile(profile_id, FrameType::AuthResult, auth.seq(), &[0]).unwrap(),
        )
        .await;
        let begin = read_test_frame(stream).await;
        assert_eq!(begin.profile_id(), profile_id);
        assert_eq!(begin.frame_type(), FrameType::SetupAuthBegin);
        let mut challenge = [0u8; 26];
        challenge[..4].copy_from_slice(&session_id.to_le_bytes());
        write_test_frame(
            stream,
            CprFrame::new_for_profile(
                profile_id,
                FrameType::SetupAuthChallenge,
                begin.seq(),
                &challenge,
            )
            .unwrap(),
        )
        .await;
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
                crate::cpr_protocol::INJECTION_PROFILE_ID
            );
        }
    }
}
