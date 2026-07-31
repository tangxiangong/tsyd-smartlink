//! SoftAP discovery for the per-device STA-MAC onboarding identity.
//!
//! Product numbers are intentionally absent from this module. A setup hotspot
//! is identified only by `TSYD-<STA MAC suffix>-SETUP`; the complete STA MAC is
//! verified later against the independently supplied device setup code.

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
    setup_code::SetupCode,
    wifi_onboarding::{
        OnboardingTcpSession, WifiOnboardingErrorCode, WifiOnboardingErrorDto,
        WifiOnboardingErrorField, WifiOnboardingGenerationRequest, WifiOnboardingMethod,
        WifiOnboardingPhase, WifiOnboardingStartResultDto, WifiOnboardingState,
        device_display_name,
    },
    wifi_provisioning,
};

const SOFTAP_ADDRESS: std::net::Ipv4Addr = std::net::Ipv4Addr::new(192, 168, 240, 1);
const DEVICE_TCP_PORT: u16 = 18_080;
const SOFTAP_TCP_WAIT: Duration = Duration::from_secs(20);
const DEVICE_NETWORK_WAIT: Duration = Duration::from_secs(40);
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
    pub sta_mac_suffix: String,
    pub rssi: i32,
}

pub(crate) struct SoftApOnboardingRequest<'a> {
    pub generation: u64,
    pub soft_ap_device_id: &'a str,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
    pub setup_code: &'a str,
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
        Err(_) => {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                Some(WifiOnboardingErrorField::Timeout),
                true,
            ));
        }
        Ok(Err(SoftApScanFailure::Busy)) => {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::OperationBusy,
                Some(WifiOnboardingErrorField::Method),
                true,
            ));
        }
        Ok(Err(SoftApScanFailure::Cancelled)) => {
            return Err(WifiOnboardingErrorDto::cancelled());
        }
        Ok(Err(SoftApScanFailure::Interface)) => {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::InterfaceUnavailable,
                Some(WifiOnboardingErrorField::Interface),
                true,
            ));
        }
        Ok(Err(SoftApScanFailure::Internal)) => {
            return Err(WifiOnboardingErrorDto::internal());
        }
        Ok(Ok(networks)) => networks,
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
        soft_ap_device_id,
        target_ssid,
        target_password,
        setup_code,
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
    let softap_ssid = softap_ssid_from_device_id(soft_ap_device_id)?;
    let setup_code = SetupCode::parse(setup_code).map_err(|_| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::SetupCodeInvalid,
            Some(WifiOnboardingErrorField::SetupCode),
            true,
        )
    })?;
    if !setup_code.matches_softap_ssid(&softap_ssid) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::SetupCodeInvalid,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        ));
    }
    host_wifi::ensure_wifi_info_access(app).await.map_err(|_| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::InterfaceUnavailable,
            Some(WifiOnboardingErrorField::Interface),
            true,
        )
    })?;
    ensure_softap_visible(&softap_ssid).await?;
    ensure_no_softap_route_conflict(app, &softap_ssid).await?;
    onboarding_state.ensure_current(generation)?;

    let psk = setup_code.derive_softap_psk();
    wifi_provisioning::join_softap_with_password(
        app,
        platform_state,
        softap_ssid.clone(),
        psk,
        false,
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
            return Err(restore_after_softap_failure(platform_state, error).await);
        }
    };
    let device_session_id = match session
        .authenticate_setup(
            onboarding_state,
            generation,
            &setup_code,
            WifiOnboardingMethod::Softap,
        )
        .await
    {
        Ok(session_id) => session_id,
        Err(error) => {
            return Err(restore_after_softap_failure(platform_state, error).await);
        }
    };
    if let Err(error) = onboarding_state.set_device_session(generation, device_session_id) {
        let _ = session.send_cancel(device_session_id, 1).await;
        return Err(restore_after_softap_failure(platform_state, error).await);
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
            let _ = session.send_cancel(device_session_id, 2).await;
            return Err(restore_after_softap_failure(platform_state, error).await);
        }
    };
    drop(session);

    wifi_provisioning::restore_onboarding_network(platform_state)
        .await
        .map_err(|_| {
            WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::NetworkRestoreFailed, None, true)
        })?;
    onboarding_state.set_phase(generation, WifiOnboardingPhase::WaitingForDeviceNetwork)?;
    let endpoint_address = endpoint
        .host
        .parse()
        .map_err(|_| WifiOnboardingErrorDto::internal())?;
    drop(
        OnboardingTcpSession::connect(
            endpoint_address,
            endpoint.port,
            onboarding_state,
            generation,
            DEVICE_NETWORK_WAIT,
        )
        .await?,
    );
    onboarding_state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry)?;
    Ok(WifiOnboardingStartResultDto {
        generation,
        method: WifiOnboardingMethod::Softap,
        endpoint,
        device_session_id,
        device_display_name: device_display_name(setup_code.sta_mac()),
    })
}

fn softap_ssid_from_device_id(device_id: &str) -> Result<String, WifiOnboardingErrorDto> {
    let suffix = device_id.strip_prefix("setup-").ok_or_else(|| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        )
    })?;
    if suffix.len() != 6 || !suffix.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        ));
    }
    Ok(format!("TSYD-{}-SETUP", suffix.to_ascii_uppercase()))
}

async fn ensure_softap_visible(ssid: &str) -> Result<(), WifiOnboardingErrorDto> {
    let expected = ssid.to_string();
    let count = tokio::task::spawn_blocking(move || {
        platform_scan_softaps().map(|networks| {
            networks
                .into_iter()
                .filter(|network| network.ssid == expected)
                .count()
        })
    })
    .await
    .map_err(|_| WifiOnboardingErrorDto::internal())?
    .map_err(|_| WifiOnboardingErrorDto::internal())?;
    if count != 1 {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNotReceived,
            Some(WifiOnboardingErrorField::SoftApDevice),
            true,
        ));
    }
    Ok(())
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

async fn restore_after_softap_failure(
    platform_state: &wifi_provisioning::WifiProvisioningState,
    primary: WifiOnboardingErrorDto,
) -> WifiOnboardingErrorDto {
    if wifi_provisioning::restore_onboarding_network(platform_state)
        .await
        .is_err()
    {
        WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::NetworkRestoreFailed, None, true)
    } else {
        primary
    }
}

pub fn parse_softap_sta_mac_suffix(ssid: &str) -> Option<[u8; 3]> {
    let suffix = ssid
        .strip_prefix("TSYD-")?
        .strip_suffix("-SETUP")?
        .as_bytes();
    if suffix.len() != 6 || !suffix.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    let mut result = [0; 3];
    for (index, pair) in suffix.chunks_exact(2).enumerate() {
        result[index] = (hex_value(pair[0])? << 4) | hex_value(pair[1])?;
    }
    Some(result)
}

#[cfg(test)]
fn setup_code_matches_softap(sta_mac: [u8; 6], softap_ssid: &str) -> bool {
    parse_softap_sta_mac_suffix(softap_ssid)
        .is_some_and(|suffix| suffix == sta_mac[sta_mac.len() - suffix.len()..])
}

fn hex_value(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn normalize_softaps(
    networks: impl IntoIterator<Item = ScannedNetwork>,
) -> Vec<SoftApCandidateDto> {
    let mut networks = networks
        .into_iter()
        .filter_map(|network| {
            let suffix = parse_softap_sta_mac_suffix(&network.ssid)?;
            let suffix_text = suffix
                .iter()
                .map(|byte| format!("{byte:02X}"))
                .collect::<String>();
            Some(SoftApCandidateDto {
                id: format!("setup-{}", suffix_text.to_ascii_lowercase()),
                ssid: network.ssid,
                display_name: format!("TSYD 设备 {suffix_text}"),
                sta_mac_suffix: suffix_text,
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
    let text = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-t",
                "--escape",
                "yes",
                "-f",
                "SSID,SIGNAL",
                "device",
                "wifi",
                "list",
                "--rescan",
                "yes",
            ]),
            "扫描 Linux WiFi 网络",
        )?,
        "扫描 Linux WiFi 网络",
    )?;
    Ok(text
        .lines()
        .filter_map(|line| {
            let (ssid, signal) = line.rsplit_once(':')?;
            Some(ScannedNetwork {
                ssid: ssid.replace("\\:", ":").replace("\\\\", "\\"),
                rssi: signal.parse::<i32>().ok()? / 2 - 100,
            })
        })
        .collect())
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
    fn parser_accepts_only_sta_mac_setup_ssids() {
        assert_eq!(
            parse_softap_sta_mac_suffix("TSYD-A1b2C3-SETUP"),
            Some([0xA1, 0xB2, 0xC3])
        );
        assert!(parse_softap_sta_mac_suffix("TS-3003E00000001").is_none());
        assert!(parse_softap_sta_mac_suffix("TSYD-A1B2C3").is_none());
    }

    #[test]
    fn setup_code_mac_must_match_the_selected_softap() {
        assert!(setup_code_matches_softap(
            [0x02, 0x11, 0x22, 0xA1, 0xB2, 0xC3],
            "TSYD-A1B2C3-SETUP"
        ));
    }

    #[test]
    fn normalization_rejects_duplicate_sta_mac_hotspots() {
        let networks = normalize_softaps([
            ScannedNetwork {
                ssid: "TSYD-A1B2C3-SETUP".to_string(),
                rssi: -70,
            },
            ScannedNetwork {
                ssid: "TSYD-A1B2C3-SETUP".to_string(),
                rssi: -45,
            },
        ]);

        assert!(networks.is_empty());
    }

    #[test]
    fn normalization_exposes_only_the_sta_mac_identity() {
        let networks = normalize_softaps([ScannedNetwork {
            ssid: "TSYD-A1B2C3-SETUP".to_string(),
            rssi: -45,
        }]);

        assert_eq!(
            networks,
            [SoftApCandidateDto {
                id: "setup-a1b2c3".to_string(),
                ssid: "TSYD-A1B2C3-SETUP".to_string(),
                display_name: "TSYD 设备 A1B2C3".to_string(),
                sta_mac_suffix: "A1B2C3".to_string(),
                rssi: -45,
            }]
        );
    }
}
