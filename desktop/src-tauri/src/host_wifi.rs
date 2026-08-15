use std::process::{Command, Output};

use serde::Serialize;
use tauri::AppHandle;
use zeroize::Zeroizing;

#[cfg(target_os = "macos")]
use objc2_core_location::{CLAuthorizationStatus, CLLocationManager};

#[cfg(target_os = "macos")]
const MACOS_LOCATION_AUTH_POLL_INTERVAL: std::time::Duration =
    std::time::Duration::from_millis(500);
#[cfg(target_os = "macos")]
const MACOS_LOCATION_AUTH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentWifiNetworkDto {
    pub ssid: String,
}

pub(crate) struct WifiCredentials {
    pub ssid: String,
    pub password: Zeroizing<String>,
}

#[tauri::command]
pub async fn current_wifi_network(app: AppHandle) -> Result<CurrentWifiNetworkDto, String> {
    current_wifi_ssid_optional(&app)
        .await?
        .ok_or_else(|| "未检测到电脑当前连接的 WiFi".to_string())
        .map(|ssid| CurrentWifiNetworkDto { ssid })
}

pub(crate) async fn current_wifi_credentials(app: &AppHandle) -> Result<WifiCredentials, String> {
    ensure_wifi_info_access(app).await?;
    let app_name = app.package_info().name.clone();
    tokio::task::spawn_blocking(move || {
        let ssid = current_ssid(&app_name)?;
        let password = platform_wifi_password(&ssid)?;
        Ok(WifiCredentials { ssid, password })
    })
    .await
    .map_err(|error| format!("读取当前 WiFi 凭据任务失败：{error}"))?
}

pub(crate) async fn current_wifi_ssid_optional(app: &AppHandle) -> Result<Option<String>, String> {
    ensure_wifi_info_access(app).await?;
    let app_name = app.package_info().name.clone();
    tokio::task::spawn_blocking(move || current_ssid_optional(&app_name))
        .await
        .map_err(|error| format!("读取当前 WiFi 任务失败：{error}"))?
}

pub(crate) async fn current_wifi_bssid(
    app: &AppHandle,
    expected_ssid: &str,
) -> Result<String, String> {
    ensure_wifi_info_access(app).await?;
    let expected_ssid = expected_ssid.to_owned();
    tokio::task::spawn_blocking(move || platform_current_bssid(&expected_ssid))
        .await
        .map_err(|error| format!("读取当前 WiFi 接入点任务失败：{error}"))?
}

pub(crate) async fn current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    let expected_ssid = expected_ssid.to_owned();
    tokio::task::spawn_blocking(move || platform_current_wifi_is_24ghz(&expected_ssid))
        .await
        .map_err(|error| format!("读取当前 WiFi 频段任务失败：{error}"))?
}

#[cfg(not(target_os = "macos"))]
pub(crate) async fn ensure_wifi_info_access(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
async fn macos_location_authorization_status(
    app: &AppHandle,
    request_if_undetermined: bool,
) -> Result<CLAuthorizationStatus, String> {
    let (status_tx, status_rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        // CoreLocation authorization must be requested from the application main thread.
        let manager = unsafe { CLLocationManager::new() };
        let status = unsafe { manager.authorizationStatus() };
        if request_if_undetermined && status == CLAuthorizationStatus::NotDetermined {
            unsafe { manager.requestWhenInUseAuthorization() };
            // CoreLocation requires the manager to stay alive while the system prompt is open.
            std::mem::forget(manager);
        }
        let _ = status_tx.send(status);
    })
    .map_err(|error| format!("无法请求 macOS 定位权限：{error}"))?;

    status_rx
        .await
        .map_err(|_| "macOS 定位权限请求未完成".to_string())
}

#[cfg(target_os = "macos")]
pub(crate) async fn ensure_wifi_info_access(app: &AppHandle) -> Result<(), String> {
    if ssid::get_ssid().is_some_and(|ssid| !ssid.trim().is_empty()) {
        return Ok(());
    }

    let app_name = &app.package_info().name;
    let mut status = macos_location_authorization_status(app, true).await?;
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
        if ssid::get_ssid().is_some_and(|ssid| !ssid.trim().is_empty()) {
            return Ok(());
        }
        status = macos_location_authorization_status(app, false).await?;
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn current_ssid(_app_name: &str) -> Result<String, String> {
    current_ssid_optional(_app_name)?.ok_or_else(|| "未检测到电脑当前连接的 WiFi".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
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
    crate::network_manager::current_wifi().map(|network| network.map(|network| network.ssid))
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
fn platform_current_bssid(expected_ssid: &str) -> Result<String, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let current_ssid = unsafe { interface.ssid() }
        .ok_or_else(|| "macOS 未检测到电脑当前连接的 WiFi".to_string())?
        .to_string();
    if current_ssid != expected_ssid {
        return Err("目标 WiFi 不是电脑当前连接的网络，请在高级设置中输入 BSSID".to_string());
    }
    unsafe { interface.bssid() }
        .map(|bssid| bssid.to_string())
        .ok_or_else(|| "macOS 无法读取当前 WiFi 的 BSSID，请检查定位权限".to_string())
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
    eprintln!("[WiFi] 当前信道：{channel_number}，CoreWLAN 频段：{band}");
    Ok((1..=14).contains(&channel_number))
}

#[cfg(target_os = "macos")]
fn macos_location_settings_hint(app_name: &str) -> String {
    format!("请在“系统设置 → 隐私与安全性 → 定位服务”中允许“{app_name}”")
}

#[cfg(target_os = "macos")]
fn macos_location_waiting_hint(app_name: &str) -> String {
    format!(
        "macOS 定位权限仍在等待确认；请在系统授权窗口中选择“允许”，或{}",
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

fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command
        .output()
        .map_err(|error| format!("{action}失败：{error}"))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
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
fn platform_current_bssid(expected_ssid: &str) -> Result<String, String> {
    windows_current_bssid(expected_ssid)
}

#[cfg(target_os = "windows")]
fn platform_current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    windows_current_frequency_khz(expected_ssid).map(|frequency| frequency < 3_000_000)
}

#[cfg(target_os = "windows")]
fn windows_current_frequency_khz(expected_ssid: &str) -> Result<u32, String> {
    use std::{ffi::c_void, mem, ptr, slice};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_BSS_LIST, WLAN_CONNECTION_ATTRIBUTES,
            WLAN_INTERFACE_INFO_LIST, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
            WlanGetNetworkBssList, WlanOpenHandle, WlanQueryInterface, dot11_BSS_type_any,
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
        drop(attributes_memory);

        let mut raw_bss_list = ptr::null_mut::<WLAN_BSS_LIST>();
        let code = unsafe {
            WlanGetNetworkBssList(
                handle.0,
                &interface.InterfaceGuid,
                &current_ssid,
                dot11_BSS_type_any,
                0,
                ptr::null(),
                &mut raw_bss_list,
            )
        };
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

#[cfg(target_os = "windows")]
fn windows_current_bssid(expected_ssid: &str) -> Result<String, String> {
    use std::{ffi::c_void, mem, ptr, slice};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_CONNECTION_ATTRIBUTES, WLAN_INTERFACE_INFO_LIST,
            WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory, WlanOpenHandle,
            WlanQueryInterface, wlan_interface_state_connected,
            wlan_intf_opcode_current_connection,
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
    let _interfaces_memory = WlanMemory(raw_interfaces.cast());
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
        let _attributes_memory = WlanMemory(raw_attributes);
        let attributes = unsafe { &*raw_attributes.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
        let association = &attributes.wlanAssociationAttributes;
        let ssid_length = association.dot11Ssid.uSSIDLength as usize;
        if std::str::from_utf8(&association.dot11Ssid.ucSSID[..ssid_length]).ok()
            != Some(expected_ssid)
        {
            continue;
        }
        return Ok(association
            .dot11Bssid
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<Vec<_>>()
            .join(":"));
    }
    Err("目标 WiFi 不是电脑当前连接的网络，请在高级设置中输入 BSSID".to_string())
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
    crate::network_manager::current_password(ssid)
}

#[cfg(target_os = "linux")]
fn platform_current_bssid(expected_ssid: &str) -> Result<String, String> {
    crate::network_manager::current_bssid(expected_ssid)
}

#[cfg(target_os = "linux")]
fn platform_current_wifi_is_24ghz(_expected_ssid: &str) -> Result<bool, String> {
    Err("当前平台无法读取 WiFi 频段".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_wifi_password(_ssid: &str) -> Result<Zeroizing<String>, String> {
    Err("当前平台暂不支持自动共享 WiFi 凭据".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_current_bssid(_expected_ssid: &str) -> Result<String, String> {
    Err("当前平台暂不支持自动读取 WiFi BSSID".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_current_wifi_is_24ghz(_expected_ssid: &str) -> Result<bool, String> {
    Err("当前平台无法读取 WiFi 频段".to_string())
}

#[cfg(test)]
mod tests {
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

    #[cfg(target_os = "linux")]
    #[test]
    fn connected_wifi_device_parser_returns_active_wifi_interface() {
        assert_eq!(
            super::parse_connected_wifi_device("wlan0:wifi:connected"),
            Some("wlan0")
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_profile_parser_returns_key_material() {
        let profile = "<MSM><security><sharedKey><keyMaterial>secret</keyMaterial></sharedKey></security></MSM>";

        assert_eq!(super::xml_value(profile, "keyMaterial"), Some("secret"));
    }
}
