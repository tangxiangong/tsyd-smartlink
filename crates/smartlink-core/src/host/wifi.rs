//! 读取当前 Wi-Fi 状态、频道和保存在系统凭据库中的连接凭据。

#[cfg(target_os = "macos")]
use smartlink_storage::diagnostics;
#[cfg(target_os = "macos")]
use std::process::{Command, Output};

use serde::Serialize;
use zeroize::Zeroizing;

#[cfg(any(target_os = "macos", target_os = "ios"))]
use objc2_core_location::{CLAuthorizationStatus, CLLocationManager};

#[cfg(any(target_os = "macos", target_os = "ios"))]
const MACOS_LOCATION_AUTH_POLL_INTERVAL: std::time::Duration =
    std::time::Duration::from_millis(500);
#[cfg(any(target_os = "macos", target_os = "ios"))]
const MACOS_LOCATION_AUTH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
#[cfg(target_os = "macos")]
const LOCATION_PLATFORM: &str = "macOS ";
#[cfg(target_os = "ios")]
const LOCATION_PLATFORM: &str = "";

/// 平台层识别位置权限拒绝的稳定前缀；上层据此映射到 `wlanAccessDenied`。
const WLAN_ACCESS_DENIED_MARKER: &str = "WLAN_ACCESS_DENIED:";

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(target_os = "android", derive(serde::Deserialize))]
#[serde(rename_all = "camelCase")]
pub struct CurrentWifiNetworkDto {
    pub ssid: String,
    /// 系统支持为此网络自动获取配网凭据。
    pub can_share_credentials: bool,
    /// 系统未提供安全类型时为空，例如 Android 12 之前。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub password_required: Option<bool>,
}

pub(crate) struct WifiCredentials {
    pub ssid: String,
    pub password: Zeroizing<String>,
}

pub async fn current_wifi_network() -> Result<CurrentWifiNetworkDto, String> {
    current_wifi_network_optional()
        .await?
        .ok_or_else(|| "未检测到当前连接的 WiFi".to_string())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
pub(crate) async fn current_wifi_credentials() -> Result<WifiCredentials, String> {
    current_wifi_network().await?.into_open_credentials()
}

#[cfg(any(test, target_os = "ios", target_os = "android"))]
impl CurrentWifiNetworkDto {
    fn into_open_credentials(self) -> Result<WifiCredentials, String> {
        // 现有配网协议需要应用提供凭据。只有系统确认开放的网络可以发送空密码。
        if !self.can_share_credentials {
            return Err("当前配网方式无法从手机读取此 WiFi 的凭据".into());
        }
        Ok(WifiCredentials {
            ssid: self.ssid,
            password: Zeroizing::new(String::new()),
        })
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub(crate) async fn current_wifi_credentials() -> Result<WifiCredentials, String> {
    ensure_wifi_info_access().await?;
    let app_name = "TSYD SmartLink";
    tokio::task::spawn_blocking(move || {
        let ssid = current_ssid(app_name)?;
        let password = platform_wifi_password(&ssid)?;
        Ok(WifiCredentials { ssid, password })
    })
    .await
    .map_err(|error| format!("读取当前 WiFi 凭据任务失败：{error}"))?
}

pub(crate) async fn current_wifi_ssid_optional() -> Result<Option<String>, String> {
    Ok(current_wifi_network_optional()
        .await?
        .map(|network| network.ssid))
}

async fn current_wifi_network_optional() -> Result<Option<CurrentWifiNetworkDto>, String> {
    ensure_wifi_info_access().await?;
    tokio::task::spawn_blocking(platform_current_wifi_network)
        .await
        .map_err(|error| format!("读取当前 WiFi 任务失败：{error}"))?
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn platform_current_wifi_network() -> Result<Option<CurrentWifiNetworkDto>, String> {
    Ok(
        current_ssid_optional("TSYD SmartLink")?.map(|ssid| CurrentWifiNetworkDto {
            ssid,
            can_share_credentials: true,
            password_required: None,
        }),
    )
}

#[cfg(target_os = "android")]
pub(crate) fn platform_current_wifi_network() -> Result<Option<CurrentWifiNetworkDto>, String> {
    crate::host::android::call("currentNetwork", "", "")?
        .map(|network| serde_json::from_str(&network))
        .transpose()
        .map_err(|error| format!("无法解析 Android 当前 WiFi 状态：{error}"))
}

pub(crate) async fn current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    let expected_ssid = expected_ssid.to_owned();
    tokio::task::spawn_blocking(move || platform_current_wifi_is_24ghz(&expected_ssid))
        .await
        .map_err(|error| format!("读取当前 WiFi 频段任务失败：{error}"))?
}

#[cfg(not(any(target_os = "macos", target_os = "ios")))]
pub(crate) async fn ensure_wifi_info_access() -> Result<(), String> {
    Ok(())
}

/*
 * Windows 11 24H2 起，未授予“精确位置”时 WlanScan、WlanGetAvailableNetworkList、
 * WlanGetNetworkBssList 与 WlanQueryInterface(current_connection) 都返回
 * ERROR_ACCESS_DENIED。该错误与“没有适配器/没有网络”完全不同，必须单独识别，
 * 否则会被折叠成设备热点不存在或接口不可用，用户无从修复。
 */
#[cfg(target_os = "windows")]
pub(crate) fn wlan_access_denied_error() -> String {
    format!(
        "{WLAN_ACCESS_DENIED_MARKER}Windows 未授予位置权限，SmartLink 无法读取 Wi-Fi 网络列表。请在“设置 → 隐私和安全性 → 位置”中允许应用访问精确位置，然后重试。"
    )
}

pub(crate) fn is_wlan_access_denied(error: &str) -> bool {
    error.starts_with(WLAN_ACCESS_DENIED_MARKER)
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
async fn macos_location_authorization_status(
    request_if_undetermined: bool,
) -> Result<CLAuthorizationStatus, String> {
    let (status_tx, status_rx) = tokio::sync::oneshot::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        // CoreLocation authorization must be requested from the application main thread.
        thread_local! {
            static MANAGER: objc2::rc::Retained<CLLocationManager> = unsafe { CLLocationManager::new() };
        }
        let status = MANAGER.with(|manager| unsafe { manager.authorizationStatus() });
        if request_if_undetermined && status == CLAuthorizationStatus::NotDetermined {
            MANAGER.with(|manager| unsafe { manager.requestWhenInUseAuthorization() });
        }
        let _ = status_tx.send(status);
    });

    status_rx
        .await
        .map_err(|_| format!("{LOCATION_PLATFORM}定位权限请求未完成"))
}

#[cfg(target_os = "macos")]
async fn apple_has_current_ssid() -> bool {
    ssid::get_ssid().is_some_and(|ssid| !ssid.trim().is_empty())
}

#[cfg(target_os = "ios")]
async fn apple_has_current_ssid() -> bool {
    tokio::task::spawn_blocking(ios_current_ssid)
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .is_some()
}

#[cfg(target_os = "ios")]
pub(crate) fn ios_current_ssid() -> Result<Option<String>, String> {
    Ok(platform_current_wifi_network()?.map(|network| network.ssid))
}

#[cfg(target_os = "ios")]
fn platform_current_wifi_network() -> Result<Option<CurrentWifiNetworkDto>, String> {
    use objc2::{runtime::NSObjectProtocol, sel};
    use objc2_network_extension::{NEHotspotNetwork, NEHotspotNetworkSecurityType};
    let (sender, receiver) = std::sync::mpsc::channel();
    let callback = block2::RcBlock::new(move |network: *mut NEHotspotNetwork| {
        // NetworkExtension 在回调期间持有对象。securityType 从 iOS 15 起可调用。
        let details = unsafe { network.as_ref() }.and_then(|network| {
            let ssid = unsafe { network.SSID() }.to_string();
            if ssid.is_empty() {
                return None;
            }
            let password_required = network
                .respondsToSelector(sel!(securityType))
                .then(|| unsafe { network.securityType() })
                .filter(|security| *security != NEHotspotNetworkSecurityType::Unknown)
                .map(|security| security != NEHotspotNetworkSecurityType::Open);
            Some(CurrentWifiNetworkDto {
                ssid,
                can_share_credentials: password_required == Some(false),
                password_required,
            })
        });
        let _ = sender.send(details);
    });
    unsafe { NEHotspotNetwork::fetchCurrentWithCompletionHandler(&callback) };
    receiver
        .recv_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| "读取当前 Wi-Fi 名称超时".into())
}

/// iOS 与 macOS 都要求定位授权后才返回当前 Wi-Fi 名称。
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) async fn ensure_wifi_info_access() -> Result<(), String> {
    if apple_has_current_ssid().await {
        return Ok(());
    }

    let app_name = "TSYD SmartLink";
    let mut status = macos_location_authorization_status(true).await?;
    let deadline = tokio::time::Instant::now() + MACOS_LOCATION_AUTH_TIMEOUT;

    loop {
        if status == CLAuthorizationStatus::Denied || status == CLAuthorizationStatus::Restricted {
            return Err(macos_location_settings_hint(app_name));
        }
        if status == CLAuthorizationStatus::AuthorizedAlways
            || status == CLAuthorizationStatus::AuthorizedWhenInUse
        {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(macos_location_waiting_hint(app_name));
        }

        tokio::time::sleep(MACOS_LOCATION_AUTH_POLL_INTERVAL).await;
        if apple_has_current_ssid().await {
            return Ok(());
        }
        status = macos_location_authorization_status(false).await?;
    }
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "linux",
    target_os = "ios",
    target_os = "android"
)))]
fn current_ssid(_app_name: &str) -> Result<String, String> {
    current_ssid_optional(_app_name)?.ok_or_else(|| "未检测到电脑当前连接的 WiFi".to_string())
}

#[cfg(target_os = "windows")]
fn current_ssid_optional(_app_name: &str) -> Result<Option<String>, String> {
    windows_wlan_access::current_ssid()
}

#[cfg(not(any(
    target_os = "ios",
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux"
)))]
fn current_ssid_optional(_app_name: &str) -> Result<Option<String>, String> {
    Ok(ssid::get_ssid().filter(|ssid| !ssid.trim().is_empty()))
}

#[cfg(target_os = "linux")]
fn current_ssid(_app_name: &str) -> Result<String, String> {
    current_ssid_optional(_app_name)?
        .ok_or_else(|| "NetworkManager 未检测到电脑当前连接的 WiFi".to_string())
}

#[cfg(target_os = "linux")]
fn current_ssid_optional(_app_name: &str) -> Result<Option<String>, String> {
    crate::host::network_manager::current_wifi().map(|network| network.map(|network| network.ssid))
}

#[cfg(target_os = "macos")]
fn current_ssid(app_name: &str) -> Result<String, String> {
    current_ssid_optional(app_name)?.ok_or_else(|| "未检测到电脑当前连接的 WiFi".to_string())
}

#[cfg(target_os = "macos")]
fn current_ssid_optional(app_name: &str) -> Result<Option<String>, String> {
    if let Some(ssid) = ssid::get_ssid().filter(|ssid| !ssid.trim().is_empty()) {
        return Ok(Some(ssid));
    }

    let interfaces = stdout_text(
        command_output(
            Command::new("/usr/sbin/networksetup").arg("-listallhardwareports"),
            "读取 macOS 网络接口",
        )?,
        "读取 macOS 网络接口",
    )?;
    let interface = macos_wifi_interface(&interfaces)
        .ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let network = stdout_text(
        command_output(
            Command::new("/usr/sbin/networksetup").args(["-getairportnetwork", interface]),
            "读取当前 WiFi",
        )?,
        "读取当前 WiFi",
    )?;
    if let Some(ssid) = macos_wifi_ssid(&network) {
        return Ok(Some(ssid));
    }
    if network.contains("not associated") || network.contains("not connected") {
        return Ok(None);
    }
    Err(format!(
        "无法读取当前 WiFi 名称，{}",
        macos_location_settings_hint(app_name)
    ))
}

#[cfg(target_os = "macos")]
fn platform_current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let current_ssid = unsafe { interface.ssid() }
        .ok_or_else(|| "macOS 未检测到电脑当前连接的 WiFi".to_string())?
        .to_string();
    if current_ssid != expected_ssid {
        return Err("macOS 当前 WiFi 已发生变化".to_string());
    }
    let channel = unsafe { interface.wlanChannel() }
        .ok_or_else(|| "macOS 无法读取当前 WiFi 信道".to_string())?;
    let channel_number = unsafe { channel.channelNumber() };
    let band = unsafe { channel.channelBand() }.0;
    diagnostics::record(
        "DEBUG",
        "host.wifi.band",
        serde_json::json!({"channel": channel_number, "band": band}),
    );
    Ok((1..=14).contains(&channel_number))
}

#[cfg(target_os = "macos")]
fn macos_location_settings_hint(app_name: &str) -> String {
    format!("请在“系统设置 → 隐私与安全性 → 定位服务”中允许“{app_name}”")
}

#[cfg(target_os = "ios")]
fn macos_location_settings_hint(app_name: &str) -> String {
    format!("请在“设置 → 隐私与安全性 → 定位服务”中允许“{app_name}”")
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn macos_location_waiting_hint(app_name: &str) -> String {
    format!(
        "{LOCATION_PLATFORM}定位权限仍在等待确认；请在系统授权窗口中选择“允许”，或{}",
        macos_location_settings_hint(app_name)
    )
}

#[cfg(target_os = "macos")]
fn macos_wifi_interface(interfaces: &str) -> Option<&str> {
    interfaces.split("\n\n").find_map(|block| {
        let mut is_wifi = false;
        let mut device = None;
        for line in block.lines() {
            if let Some(port) = line.strip_prefix("Hardware Port: ") {
                is_wifi = port == "Wi-Fi" || port == "AirPort";
            } else if let Some(value) = line.strip_prefix("Device: ") {
                device = Some(value.trim());
            }
        }
        (is_wifi && device.is_some())
            .then_some(device?)
            .filter(|value| !value.is_empty())
    })
}

#[cfg(target_os = "macos")]
fn macos_wifi_ssid(output: &str) -> Option<String> {
    let (_, ssid) = output.split_once(": ")?;
    let ssid = ssid.trim();
    (!ssid.is_empty() && !ssid.eq_ignore_ascii_case("none")).then(|| ssid.to_string())
}

#[cfg(target_os = "macos")]
fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command
        .output()
        .map_err(|error| format!("{action}失败：{error}"))
}

#[cfg(target_os = "macos")]
fn stdout_text(output: Output, action: &str) -> Result<String, String> {
    if !output.status.success() {
        return Err(format!("{action}失败"));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim().to_string())
        .map_err(|_| format!("{action}返回了无效文本"))
}

#[cfg(target_os = "macos")]
fn platform_wifi_password(ssid: &str) -> Result<Zeroizing<String>, String> {
    let output = command_output(
        Command::new("/usr/bin/security").args([
            "find-generic-password",
            "-D",
            "AirPort network password",
            "-a",
            ssid,
            "-w",
        ]),
        "请求系统授权",
    )?;
    let password = stdout_text(output, "读取当前 WiFi 凭据")
        .map_err(|_| "无法读取当前 WiFi 凭据，请在系统授权窗口中允许访问".to_string())?;
    Ok(Zeroizing::new(password))
}

#[cfg(target_os = "windows")]
mod windows_wlan_access {
    use std::{ffi::c_void, mem, ptr, slice};

    use windows_sys::Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
            WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory, WlanOpenHandle,
            WlanQueryInterface, wlan_intf_opcode_current_connection,
        },
    };

    use super::wlan_access_denied_error;

    const ERROR_SUCCESS: u32 = 0;

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { WlanCloseHandle(self.0, ptr::null()) };
        }
    }

    struct WlanMemory(*mut c_void);

    impl Drop for WlanMemory {
        fn drop(&mut self) {
            unsafe { WlanFreeMemory(self.0) };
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
            return Err(format!("打开 Windows WiFi 服务失败（Windows 错误 {code}）"));
        }
        Ok(Handle(handle))
    }

    /// 读取当前连接的 SSID。
    ///
    /// `ssid` crate 把任何 API 失败都折叠成 `None`，无法区分“未连接”与“位置权限
    /// 被拒”。这里直接查询 WLAN，让被拒场景可以映射到可操作的用户提示。
    pub(super) fn current_ssid() -> Result<Option<String>, String> {
        let handle = open()?;
        let mut raw_interfaces = ptr::null_mut::<WLAN_INTERFACE_INFO_LIST>();
        let code = unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut raw_interfaces) };
        if code == ERROR_ACCESS_DENIED {
            return Err(wlan_access_denied_error());
        }
        if code != ERROR_SUCCESS {
            return Err(format!("枚举 Windows WiFi 接口失败（Windows 错误 {code}）"));
        }
        let interfaces_memory = WlanMemory(raw_interfaces.cast());
        let interface_list = unsafe { &*raw_interfaces };
        let interfaces = unsafe {
            slice::from_raw_parts(
                interface_list.InterfaceInfo.as_ptr(),
                interface_list.dwNumberOfItems as usize,
            )
        }
        .to_vec();
        drop(interfaces_memory);

        for interface in &interfaces {
            let mut size = 0;
            let mut data = ptr::null_mut();
            let code = unsafe {
                WlanQueryInterface(
                    handle.0,
                    &interface.InterfaceGuid,
                    wlan_intf_opcode_current_connection,
                    ptr::null(),
                    &mut size,
                    &mut data,
                    ptr::null_mut(),
                )
            };
            if code == ERROR_ACCESS_DENIED {
                return Err(wlan_access_denied_error());
            }
            // 未连接的接口会以其他错误码失败，继续尝试下一个接口。
            if code != ERROR_SUCCESS {
                continue;
            }
            let memory = WlanMemory(data);
            if (size as usize) < mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                continue;
            }
            let attributes = unsafe { &*data.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
            let dot11 = &attributes.wlanAssociationAttributes.dot11Ssid;
            let length = usize::try_from(dot11.uSSIDLength).unwrap_or(0);
            let name = dot11
                .ucSSID
                .get(..length)
                .and_then(|bytes| std::str::from_utf8(bytes).ok())
                .filter(|name| !name.trim().is_empty())
                .map(str::to_string);
            drop(memory);
            if name.is_some() {
                return Ok(name);
            }
        }
        Ok(None)
    }
}

#[cfg(target_os = "windows")]
fn platform_wifi_password(ssid: &str) -> Result<Zeroizing<String>, String> {
    windows_wifi_password(ssid)
}

#[cfg(target_os = "windows")]
fn windows_wifi_password(expected_ssid: &str) -> Result<Zeroizing<String>, String> {
    use std::{ffi::c_void, mem, ptr, slice};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
            WLAN_PROFILE_GET_PLAINTEXT_KEY, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
            WlanGetProfile, WlanOpenHandle, WlanQueryInterface, wlan_interface_state_connected,
            wlan_intf_opcode_current_connection,
        },
    };
    use zeroize::Zeroize;

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { WlanCloseHandle(self.0, ptr::null()) };
        }
    }
    struct WlanMemory(*mut c_void);
    impl Drop for WlanMemory {
        fn drop(&mut self) {
            unsafe { WlanFreeMemory(self.0) };
        }
    }

    let mut negotiated = 0;
    let mut raw_handle = ptr::null_mut();
    let code = unsafe {
        WlanOpenHandle(
            WLAN_API_VERSION_2_0,
            ptr::null(),
            &mut negotiated,
            &mut raw_handle,
        )
    };
    if code != 0 {
        return Err(format!("打开 Windows WiFi 服务失败（Windows 错误 {code}）"));
    }
    let handle = Handle(raw_handle);
    let mut raw_interfaces = ptr::null_mut::<WLAN_INTERFACE_INFO_LIST>();
    let code = unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut raw_interfaces) };
    if code != 0 {
        return Err(format!("枚举 Windows WiFi 接口失败（Windows 错误 {code}）"));
    }
    let interfaces_memory = WlanMemory(raw_interfaces.cast());
    let interfaces = unsafe { &*raw_interfaces };
    let interfaces = unsafe {
        slice::from_raw_parts(
            interfaces.InterfaceInfo.as_ptr(),
            interfaces.dwNumberOfItems as usize,
        )
    };

    for interface in interfaces {
        if interface.isState != wlan_interface_state_connected {
            continue;
        }
        let mut attributes_size = 0;
        let mut raw_attributes = ptr::null_mut();
        let code = unsafe {
            WlanQueryInterface(
                handle.0,
                &interface.InterfaceGuid,
                wlan_intf_opcode_current_connection,
                ptr::null(),
                &mut attributes_size,
                &mut raw_attributes,
                ptr::null_mut(),
            )
        };
        if code != 0 || (attributes_size as usize) < mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
            continue;
        }
        let attributes_memory = WlanMemory(raw_attributes);
        let attributes = unsafe { &*raw_attributes.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
        let ssid_length = attributes.wlanAssociationAttributes.dot11Ssid.uSSIDLength as usize;
        let current_ssid = std::str::from_utf8(
            &attributes.wlanAssociationAttributes.dot11Ssid.ucSSID[..ssid_length],
        )
        .ok();
        if current_ssid != Some(expected_ssid) {
            continue;
        }
        let profile_name = attributes.strProfileName;
        drop(attributes_memory);

        let mut raw_profile = ptr::null_mut::<u16>();
        let mut flags = WLAN_PROFILE_GET_PLAINTEXT_KEY;
        let mut access = 0;
        let code = unsafe {
            WlanGetProfile(
                handle.0,
                &interface.InterfaceGuid,
                profile_name.as_ptr(),
                ptr::null(),
                &mut raw_profile,
                &mut flags,
                &mut access,
            )
        };
        if code != 0 {
            return Err("Windows 未允许读取当前 WiFi 凭据，请改为手工输入".to_string());
        }
        let profile_memory = WlanMemory(raw_profile.cast());
        let mut length = 0usize;
        while unsafe { *raw_profile.add(length) } != 0 {
            length += 1;
        }
        let mut profile = Zeroizing::new(String::from_utf16_lossy(unsafe {
            slice::from_raw_parts(raw_profile, length)
        }));
        let password = xml_unescape(
            xml_value(&profile, "keyMaterial")
                .ok_or_else(|| "当前 WiFi 配置中没有可共享的凭据，请改为手工输入".to_string())?,
        );
        profile.zeroize();
        unsafe { slice::from_raw_parts_mut(raw_profile, length) }.fill(0);
        drop(profile_memory);
        drop(interfaces_memory);
        return Ok(password);
    }
    Err("Windows 未找到当前 WiFi 的系统配置，请改为手工输入".to_string())
}

#[cfg(target_os = "windows")]
fn platform_current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    windows_current_frequency_khz(expected_ssid).map(|frequency| frequency < 3_000_000)
}

#[cfg(target_os = "windows")]
fn windows_current_frequency_khz(expected_ssid: &str) -> Result<u32, String> {
    use std::{ffi::c_void, mem, ptr, slice};
    use windows_sys::Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_BSS_LIST, WLAN_CONNECTION_ATTRIBUTES,
            WLAN_INTERFACE_INFO_LIST, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
            WlanGetNetworkBssList, WlanOpenHandle, WlanQueryInterface,
            wlan_interface_state_connected, wlan_intf_opcode_current_connection,
        },
    };

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { WlanCloseHandle(self.0, ptr::null()) };
        }
    }
    struct WlanMemory(*mut c_void);
    impl Drop for WlanMemory {
        fn drop(&mut self) {
            unsafe { WlanFreeMemory(self.0) };
        }
    }

    let mut negotiated = 0;
    let mut raw_handle = ptr::null_mut();
    let code = unsafe {
        WlanOpenHandle(
            WLAN_API_VERSION_2_0,
            ptr::null(),
            &mut negotiated,
            &mut raw_handle,
        )
    };
    if code != 0 {
        return Err(format!("打开 Windows WiFi 服务失败（Windows 错误 {code}）"));
    }
    let handle = Handle(raw_handle);
    let mut raw_interfaces = ptr::null_mut::<WLAN_INTERFACE_INFO_LIST>();
    let code = unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut raw_interfaces) };
    if code != 0 {
        return Err(format!("枚举 Windows WiFi 接口失败（Windows 错误 {code}）"));
    }
    let interfaces_memory = WlanMemory(raw_interfaces.cast());
    let interface_list = unsafe { &*raw_interfaces };
    let interfaces = unsafe {
        slice::from_raw_parts(
            interface_list.InterfaceInfo.as_ptr(),
            interface_list.dwNumberOfItems as usize,
        )
    };

    for interface in interfaces {
        if interface.isState != wlan_interface_state_connected {
            continue;
        }
        let mut attributes_size = 0;
        let mut raw_attributes = ptr::null_mut();
        let code = unsafe {
            WlanQueryInterface(
                handle.0,
                &interface.InterfaceGuid,
                wlan_intf_opcode_current_connection,
                ptr::null(),
                &mut attributes_size,
                &mut raw_attributes,
                ptr::null_mut(),
            )
        };
        if code == ERROR_ACCESS_DENIED {
            return Err(wlan_access_denied_error());
        }
        if code != 0 || (attributes_size as usize) < mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
            continue;
        }
        let attributes_memory = WlanMemory(raw_attributes);
        let attributes = unsafe { &*raw_attributes.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
        let association = &attributes.wlanAssociationAttributes;
        let ssid_length = association.dot11Ssid.uSSIDLength as usize;
        if std::str::from_utf8(&association.dot11Ssid.ucSSID[..ssid_length]).ok()
            != Some(expected_ssid)
        {
            continue;
        }
        let current_bssid = association.dot11Bssid;
        let current_ssid = association.dot11Ssid;
        let current_bss_type = association.dot11BssType;
        let security_enabled = attributes.wlanSecurityAttributes.bSecurityEnabled;
        drop(attributes_memory);

        let mut raw_bss_list = ptr::null_mut::<WLAN_BSS_LIST>();
        // 指定 SSID 时必须使用实际 BSS 类型和安全状态；any 会返回空列表，
        // 固定为未加密也会排除当前连接的加密网络。
        let code = unsafe {
            WlanGetNetworkBssList(
                handle.0,
                &interface.InterfaceGuid,
                &current_ssid,
                current_bss_type,
                security_enabled,
                ptr::null(),
                &mut raw_bss_list,
            )
        };
        if code == ERROR_ACCESS_DENIED {
            return Err(wlan_access_denied_error());
        }
        if code != 0 {
            return Err(format!("读取 Windows WiFi 信道失败（Windows 错误 {code}）"));
        }
        let bss_memory = WlanMemory(raw_bss_list.cast());
        let bss_list = unsafe { &*raw_bss_list };
        let entries = unsafe {
            slice::from_raw_parts(
                bss_list.wlanBssEntries.as_ptr(),
                bss_list.dwNumberOfItems as usize,
            )
        };
        let frequency = entries
            .iter()
            .find(|entry| entry.dot11Bssid == current_bssid)
            .map(|entry| entry.ulChCenterFrequency)
            .ok_or_else(|| "Windows 无法确定当前 WiFi 信道".to_string())?;
        drop(bss_memory);
        drop(interfaces_memory);
        return Ok(frequency);
    }
    Err("Windows 未找到当前 WiFi 连接".to_string())
}

#[cfg(any(target_os = "windows", test))]
fn xml_value<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let start_tag = format!("<{tag}>");
    let end_tag = format!("</{tag}>");
    let start = xml.find(&start_tag)? + start_tag.len();
    let end = xml[start..].find(&end_tag)? + start;
    Some(&xml[start..end])
}

#[cfg(any(target_os = "windows", test))]
fn xml_unescape(mut value: &str) -> Zeroizing<String> {
    let mut decoded = Zeroizing::new(String::with_capacity(value.len()));
    while !value.is_empty() {
        let replacement = [
            ("&amp;", '&'),
            ("&lt;", '<'),
            ("&gt;", '>'),
            ("&quot;", '"'),
            ("&apos;", '\''),
        ]
        .into_iter()
        .find(|(entity, _)| value.starts_with(entity));
        if let Some((entity, character)) = replacement {
            decoded.push(character);
            value = &value[entity.len()..];
        } else if let Some(character) = value.chars().next() {
            decoded.push(character);
            value = &value[character.len_utf8()..];
        }
    }
    decoded
}

#[cfg(target_os = "linux")]
fn platform_wifi_password(ssid: &str) -> Result<Zeroizing<String>, String> {
    crate::host::network_manager::current_password(ssid)
}

#[cfg(target_os = "linux")]
fn platform_current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    crate::host::network_manager::current_wifi_is_24ghz(expected_ssid)
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios",
    target_os = "android"
)))]
fn platform_wifi_password(_ssid: &str) -> Result<Zeroizing<String>, String> {
    Err("当前平台暂不支持自动共享 WiFi 凭据".to_string())
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn platform_current_wifi_is_24ghz(_expected_ssid: &str) -> Result<bool, String> {
    // 手机可能连到双频网络的 5 GHz 接入点，交由设备判断同名 2.4 GHz 网络是否可用。
    Ok(true)
}
#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios"
)))]
fn platform_current_wifi_is_24ghz(_expected_ssid: &str) -> Result<bool, String> {
    Err("当前平台无法读取 WiFi 频段".to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn mobile_only_uses_an_empty_password_for_an_open_network() {
        let network = super::CurrentWifiNetworkDto {
            ssid: "Clinic".into(),
            can_share_credentials: false,
            password_required: None,
        };
        assert!(network.clone().into_open_credentials().is_err());

        let credentials = super::CurrentWifiNetworkDto {
            can_share_credentials: true,
            password_required: Some(false),
            ..network
        }
        .into_open_credentials()
        .unwrap();
        assert_eq!(credentials.ssid, "Clinic");
        assert!(credentials.password.is_empty());
    }

    #[test]
    fn windows_profile_parser_decodes_password_entities_in_memory() {
        let profile =
            "<sharedKey><keyMaterial>A&amp;B&lt;C&gt;&quot;&apos;</keyMaterial></sharedKey>";
        let encoded = super::xml_value(profile, "keyMaterial").unwrap();
        assert_eq!(super::xml_unescape(encoded).as_str(), "A&B<C>\"'");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_location_hint_uses_the_registered_app_name() {
        assert_eq!(
            super::macos_location_settings_hint("TSYD SmartLink"),
            "请在“系统设置 → 隐私与安全性 → 定位服务”中允许“TSYD SmartLink”"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_location_waiting_hint_explains_both_recovery_paths() {
        assert_eq!(
            super::macos_location_waiting_hint("TSYD SmartLink"),
            "macOS 定位权限仍在等待确认；请在系统授权窗口中选择“允许”，或请在“系统设置 → 隐私与安全性 → 定位服务”中允许“TSYD SmartLink”"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_networksetup_parser_returns_wifi_interface_and_ssid() {
        let interfaces = "Hardware Port: Ethernet\nDevice: en7\n\nHardware Port: Wi-Fi\nDevice: en0\nEthernet Address: 00:11:22:33:44:55";

        assert_eq!(super::macos_wifi_interface(interfaces), Some("en0"));
        assert_eq!(
            super::macos_wifi_ssid("Current Wi-Fi Network: Office WiFi"),
            Some("Office WiFi".to_string())
        );
        assert_eq!(
            super::macos_wifi_ssid("You are not associated with an AirPort network."),
            None
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_profile_parser_returns_key_material() {
        let profile = "<MSM><security><sharedKey><keyMaterial>secret</keyMaterial></sharedKey></security></MSM>";

        assert_eq!(super::xml_value(profile, "keyMaterial"), Some("secret"));
    }
}
