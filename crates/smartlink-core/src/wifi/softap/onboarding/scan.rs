//! 读取各平台 Wi-Fi 扫描结果，提取设备热点标识并处理同名热点。

use smartlink_storage::diagnostics;
use std::{sync::atomic::Ordering, time::Duration};

use crate::{
    host,
    wifi::onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingGenerationRequest, WifiOnboardingMethod, WifiOnboardingPhase,
        WifiOnboardingState,
    },
};
use smartlink_protocol::common::wifi::softap::SoftApIdentity;

use super::{PLATFORM_SCAN_ACTIVE, SoftApCandidateDto};

#[cfg(any(target_os = "ios", target_os = "android"))]
const SOFTAP_SCAN_TIMEOUT: Duration = Duration::from_secs(120);
#[cfg(not(any(target_os = "ios", target_os = "android")))]
const SOFTAP_SCAN_TIMEOUT: Duration = Duration::from_secs(15);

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

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
struct ScannedNetwork {
    ssid: String,
    rssi: Option<i32>,
}

pub async fn wifi_onboarding_softap_scan(
    state: &WifiOnboardingState,
    request: WifiOnboardingGenerationRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<SoftApCandidateDto>, WifiOnboardingErrorDto> {
    diagnostics::operation(
        "wifi_onboarding_softap_scan",
        diagnostic_context,
        false,
        async {
            let scan_started = std::time::Instant::now();
            diagnostics::event(
                "INFO",
                "softap.scan.started",
                &format!("generation={}", request.generation),
            );
            state.prepare_scan(request.generation, WifiOnboardingMethod::Softap)?;
            let _operation = state.try_operation()?;
            state.set_phase(request.generation, WifiOnboardingPhase::Preparing)?;
            let scan_result = tokio::time::timeout(SOFTAP_SCAN_TIMEOUT, async {
                // AccessorySetupKit discovers accessories with its own system picker.
                // iOS needs location access later to identify the network to restore.
                #[cfg(not(target_os = "ios"))]
                host::wifi::ensure_wifi_info_access()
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
                    diagnostics::event(
                        "ERROR",
                        "softap.scan.interface_failed",
                        &format!("generation={} raw_error={raw_error:?}", request.generation),
                    );
                    Err(softap_scan_interface_error(&raw_error))
                }
                Ok(Err(SoftApScanFailure::Internal(raw_error))) => {
                    diagnostics::event(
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
                .map(|candidate| format!("{:?}@{:?}dBm", candidate.ssid, candidate.rssi))
                .collect::<Vec<_>>()
                .join(",");
            diagnostics::event(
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

/// 把平台扫描失败折叠成面向用户的错误码；Windows 的位置权限拒绝必须独立呈现。
fn softap_scan_interface_error(raw_error: &str) -> WifiOnboardingErrorDto {
    if host::wifi::is_wlan_access_denied(raw_error) {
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

pub fn parse_softap_product_suffix(ssid: &str) -> Option<&str> {
    let ssid = ssid.trim();
    let identity = SoftApIdentity::from_ssid(ssid).ok()?;
    let suffix_len = identity.product_suffix.len();
    Some(&ssid[ssid.len() - 6 - suffix_len..ssid.len() - 6])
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
                #[cfg(any(target_os = "ios", target_os = "android"))]
                mobile_wifi_provisioning: crate::wifi::onboarding::mobile_wifi_provisioning(
                    &network.ssid,
                    None,
                ),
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
                rssi: Some(unsafe { network.rssiValue() } as i32),
            })
        })
        .collect())
}

#[cfg(target_os = "linux")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    crate::host::network_manager::scan().map(|networks| {
        networks
            .into_iter()
            .map(|network| ScannedNetwork {
                ssid: network.ssid,
                rssi: Some(network.rssi),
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
            return Err(crate::host::wifi::wlan_access_denied_error());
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
                return Err(crate::host::wifi::wlan_access_denied_error());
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
                        rssi: Some((network.wlanSignalQuality.min(100) as i32 / 2) - 100),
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

#[cfg(target_os = "android")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    let payload = crate::host::android::call("scan", "", "")?.ok_or("WiFi 扫描失败")?;
    serde_json::from_str(&payload).map_err(|e| e.to_string())
}

#[cfg(target_os = "ios")]
fn platform_scan_softaps() -> Result<Vec<ScannedNetwork>, String> {
    unsafe extern "C" {
        fn smartlink_pick_hotspot(output: *mut std::ffi::c_char, capacity: usize) -> i32;
    }
    let mut output = [0; 33];
    // SAFETY: the native picker copies at most capacity bytes and terminates the SSID on success.
    match unsafe { smartlink_pick_hotspot(output.as_mut_ptr(), output.len()) } {
        0 => Ok(Vec::new()),
        1 => Ok(vec![ScannedNetwork {
            ssid: unsafe { std::ffi::CStr::from_ptr(output.as_ptr()) }
                .to_str()
                .map_err(|e| e.to_string())?
                .to_owned(),
            rssi: None,
        }]),
        _ => Err("iOS 设备热点选择失败".into()),
    }
}

#[cfg(not(any(
    target_os = "ios",
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux"
)))]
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
                rssi: Some(-70),
            },
            ScannedNetwork {
                ssid: "TS-3003E12345678-SETUP".to_string(),
                rssi: Some(-45),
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
            rssi: Some(-45),
        }]);

        assert_eq!(
            networks,
            [SoftApCandidateDto {
                id: "TS-3003E12345678-SETUP".to_string(),
                ssid: "TS-3003E12345678-SETUP".to_string(),
                display_name: "TS-3003E12345678".to_string(),
                product_suffix: "12345678".to_string(),
                rssi: Some(-45),
                #[cfg(any(target_os = "ios", target_os = "android"))]
                mobile_wifi_provisioning: Some(
                    crate::wifi::onboarding::MobileWifiProvisioning::Credentials,
                ),
            },]
        );
    }

    #[test]
    fn normalization_requires_a_real_visible_hotspot() {
        assert!(normalize_softaps([]).is_empty());
    }
}
