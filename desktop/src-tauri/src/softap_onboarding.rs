//! SoftAP onboarding for the per-device product-number identity.

#[cfg(target_os = "linux")]
use std::process::{Command, Output, Stdio};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{
    host_wifi, network_interfaces,
    softap_identity::SoftApIdentity,
    wifi_onboarding::{
        OnboardingTcpSession, WifiOnboardingErrorCode, WifiOnboardingErrorDto,
        WifiOnboardingErrorField, WifiOnboardingGenerationRequest, WifiOnboardingMethod,
        WifiOnboardingNetworkRecovery, WifiOnboardingPhase, WifiOnboardingStartResultDto,
        WifiOnboardingState,
    },
    wifi_provisioning,
};

const SOFTAP_ADDRESS: std::net::Ipv4Addr = std::net::Ipv4Addr::new(192, 168, 240, 1);
const DEVICE_TCP_PORT: u16 = 18_080;
const SOFTAP_TCP_WAIT: Duration = Duration::from_secs(20);
const SOFTAP_SCAN_TIMEOUT: Duration = Duration::from_secs(15);
static PLATFORM_SCAN_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SoftApScanFailure {
    Busy,
    Cancelled,
    Interface,
    Internal,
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

#[cfg(target_os = "linux")]
const COMMAND_TIMEOUT: Duration = Duration::from_secs(25);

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
    pub product_suffix: &'a str,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ScannedNetwork {
    ssid: String,
    rssi: i32,
}

#[tauri::command]
pub async fn wifi_onboarding_softap_scan(
    app: AppHandle,
    state: State<'_, WifiOnboardingState>,
    request: WifiOnboardingGenerationRequest,
) -> Result<Vec<SoftApCandidateDto>, WifiOnboardingErrorDto> {
    state.prepare_scan(request.generation, WifiOnboardingMethod::Softap)?;
    let _operation = state.try_operation()?;
    state.set_phase(request.generation, WifiOnboardingPhase::Preparing)?;
    let scan_result = tokio::time::timeout(SOFTAP_SCAN_TIMEOUT, async {
        host_wifi::ensure_wifi_info_access(&app)
            .await
            .map_err(|_| SoftApScanFailure::Interface)?;
        state
            .ensure_current(request.generation)
            .map_err(|_| SoftApScanFailure::Cancelled)?;
        let permit = PlatformScanPermit::try_acquire()?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            platform_scan_softaps().map_err(|_| SoftApScanFailure::Interface)
        })
        .await
        .map_err(|_| SoftApScanFailure::Internal)?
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
        Ok(Err(SoftApScanFailure::Interface)) => Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::InterfaceUnavailable,
            Some(WifiOnboardingErrorField::Interface),
            true,
        )),
        Ok(Err(SoftApScanFailure::Internal)) => Err(WifiOnboardingErrorDto::internal()),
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
    Ok(normalize_softaps(networks))
}

pub async fn run_softap_onboarding(
    app: &AppHandle,
    onboarding_state: &WifiOnboardingState,
    platform_state: &wifi_provisioning::WifiProvisioningState,
    request: SoftApOnboardingRequest<'_>,
) -> Result<WifiOnboardingStartResultDto, WifiOnboardingErrorDto> {
    let SoftApOnboardingRequest {
        generation,
        product_suffix,
        target_ssid,
        target_password,
    } = request;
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
    let identity = SoftApIdentity::derive(product_suffix).map_err(|_| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        )
    })?;
    let softap_ssid = identity.ssid.clone();
    let device_display_name = identity.display_name();
    host_wifi::ensure_wifi_info_access(app).await.map_err(|_| {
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
    )
    .await
    .map_err(|_| {
        if wifi_provisioning::network_restore_pending(platform_state) {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::NetworkRestoreFailed, None, true)
        } else {
            WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNetworkUnreachable,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            )
        }
    })?;
    onboarding_state.ensure_current(generation)?;

    let mut session = match OnboardingTcpSession::connect(
        SOFTAP_ADDRESS,
        DEVICE_TCP_PORT,
        onboarding_state,
        generation,
        SOFTAP_TCP_WAIT,
    )
    .await
    {
        Ok(session) => session,
        Err(error) => {
            return Err(error);
        }
    };
    let device_session_id = match session
        .begin_softap_session(onboarding_state, generation)
        .await
    {
        Ok(session_id) => session_id,
        Err(error) => {
            return Err(error);
        }
    };
    if let Err(error) = onboarding_state.set_device_session(generation, device_session_id) {
        let _ = session.send_cancel(device_session_id, 1).await;
        return Err(error);
    }

    let endpoint = match session
        .provision_wifi(
            onboarding_state,
            generation,
            device_session_id,
            target_ssid,
            target_password,
        )
        .await
    {
        Ok(endpoint) => endpoint,
        Err(error) => {
            if onboarding_state.ensure_current(generation).is_err() {
                let _ = session.send_cancel(device_session_id, 1).await;
            }
            return Err(error);
        }
    };
    drop(session);

    let network_recovery = if wifi_provisioning::restore_onboarding_network(platform_state)
        .await
        .is_ok()
    {
        onboarding_state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry)?;
        WifiOnboardingNetworkRecovery::Restored
    } else {
        onboarding_state.set_phase(generation, WifiOnboardingPhase::WaitingForNetworkRestore)?;
        WifiOnboardingNetworkRecovery::ManualRequired
    };
    Ok(WifiOnboardingStartResultDto {
        generation,
        method: WifiOnboardingMethod::Softap,
        endpoint,
        device_session_id: Some(device_session_id),
        device_display_name,
        source_peripheral_id: None,
        network_recovery,
    })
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
    let suffix = ssid.strip_prefix("TSYD-")?.strip_suffix("-SETUP")?;
    if suffix.len() != 8 || !suffix.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(suffix)
}

fn normalize_softaps(
    networks: impl IntoIterator<Item = ScannedNetwork>,
) -> Vec<SoftApCandidateDto> {
    let mut networks = networks
        .into_iter()
        .filter_map(|network| {
            let suffix_text = parse_softap_product_suffix(&network.ssid)?.to_owned();
            Some(SoftApCandidateDto {
                id: format!("setup-{suffix_text}"),
                ssid: network.ssid,
                display_name: format!("TS-3003E{suffix_text}"),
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
    let mut networks = networks.into_iter().peekable();
    while let Some(network) = networks.next() {
        if networks
            .peek()
            .is_some_and(|next| next.ssid == network.ssid)
        {
            while networks
                .peek()
                .is_some_and(|next| next.ssid == network.ssid)
            {
                networks.next();
            }
            continue;
        }
        normalized.push(network);
    }
    normalized.sort_by(|left, right| {
        right
            .rssi
            .cmp(&left.rssi)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    normalized
}

#[cfg(target_os = "linux")]
fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|_| format!("{action}失败"))?;
    let deadline = std::time::Instant::now() + COMMAND_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                return child
                    .wait_with_output()
                    .map_err(|_| format!("{action}失败"));
            }
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{action}超时"));
            }
            Err(_) => return Err(format!("{action}失败")),
        }
    }
}

#[cfg(target_os = "linux")]
fn stdout_text(output: Output, action: &str) -> Result<String, String> {
    if !output.status.success() {
        return Err(format!("{action}失败"));
    }
    String::from_utf8(output.stdout).map_err(|_| format!("{action}返回了无效文本"))
}

#[cfg(target_os = "macos")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let networks = unsafe { interface.scanForNetworksWithSSID_error(None) }
        .map_err(|_| "macOS WiFi 扫描失败".to_string())?;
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
        Foundation::HANDLE,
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
    fn parser_accepts_only_product_number_setup_ssids() {
        assert_eq!(
            parse_softap_product_suffix("TSYD-12345678-SETUP"),
            Some("12345678")
        );
        assert!(parse_softap_product_suffix("TSYD-A1B2C3-SETUP").is_none());
        assert!(parse_softap_product_suffix("TSYD-12345678").is_none());
    }

    #[test]
    fn normalization_rejects_duplicate_product_hotspots() {
        let networks = normalize_softaps([
            ScannedNetwork {
                ssid: "TSYD-12345678-SETUP".to_string(),
                rssi: -70,
            },
            ScannedNetwork {
                ssid: "TSYD-12345678-SETUP".to_string(),
                rssi: -45,
            },
        ]);

        assert!(networks.is_empty());
    }

    #[test]
    fn normalization_exposes_only_the_product_identity() {
        let networks = normalize_softaps([ScannedNetwork {
            ssid: "TSYD-12345678-SETUP".to_string(),
            rssi: -45,
        }]);

        assert_eq!(
            networks,
            [SoftApCandidateDto {
                id: "setup-12345678".to_string(),
                ssid: "TSYD-12345678-SETUP".to_string(),
                display_name: "TS-3003E12345678".to_string(),
                product_suffix: "12345678".to_string(),
                rssi: -45,
            }]
        );
    }
}
