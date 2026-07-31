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

#[cfg(not(target_os = "macos"))]
fn current_ssid(_app_name: &str) -> Result<String, String> {
    current_ssid_optional(_app_name)?.ok_or_else(|| "未检测到电脑当前连接的 WiFi".to_string())
}

#[cfg(not(target_os = "macos"))]
fn current_ssid_optional(_app_name: &str) -> Result<Option<String>, String> {
    Ok(ssid::get_ssid().filter(|ssid| !ssid.trim().is_empty()))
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
    use std::fs;

    let directory =
        tempfile::tempdir().map_err(|error| format!("无法创建临时 WiFi 配置目录：{error}"))?;
    let output = command_output(
        Command::new("netsh").args([
            "wlan",
            "export",
            "profile",
            &format!("name={ssid}"),
            &format!("folder={}", directory.path().display()),
            "key=clear",
        ]),
        "读取 Windows WLAN 配置",
    )?;
    if !output.status.success() {
        return Err("Windows 未允许读取当前 WiFi 凭据".to_string());
    }
    let profile_path = fs::read_dir(directory.path())
        .map_err(|error| format!("无法读取临时 WiFi 配置目录：{error}"))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.extension().is_some_and(|extension| extension == "xml"))
        .ok_or_else(|| "Windows 未返回当前 WiFi 配置".to_string())?;
    let profile = fs::read_to_string(profile_path)
        .map_err(|error| format!("无法读取 Windows WiFi 配置：{error}"))?;
    let password = xml_value(&profile, "keyMaterial")
        .ok_or_else(|| "当前 WiFi 配置中没有可共享的凭据".to_string())?;
    Ok(Zeroizing::new(password.to_string()))
}

#[cfg(target_os = "windows")]
fn xml_value<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let start_tag = format!("<{tag}>");
    let end_tag = format!("</{tag}>");
    let start = xml.find(&start_tag)? + start_tag.len();
    let end = xml[start..].find(&end_tag)? + start;
    Some(&xml[start..end])
}

#[cfg(target_os = "linux")]
fn platform_wifi_password(_ssid: &str) -> Result<Zeroizing<String>, String> {
    let devices = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-t",
                "--escape",
                "no",
                "-f",
                "DEVICE,TYPE,STATE",
                "device",
            ]),
            "读取 Linux 网络设备",
        )?,
        "读取 Linux 网络设备",
    )?;
    let device = devices
        .lines()
        .filter_map(parse_connected_wifi_device)
        .next()
        .ok_or_else(|| "NetworkManager 未找到当前 WiFi 设备".to_string())?;
    let connection = stdout_text(
        command_output(
            Command::new("nmcli").args(["-g", "GENERAL.CONNECTION", "device", "show", device]),
            "读取 Linux WiFi 连接",
        )?,
        "读取 Linux WiFi 连接",
    )?;
    let password = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "--show-secrets",
                "-g",
                "802-11-wireless-security.psk",
                "connection",
                "show",
                &connection,
            ]),
            "请求 NetworkManager 凭据",
        )?,
        "读取当前 WiFi 凭据",
    )?;
    Ok(Zeroizing::new(password))
}

#[cfg(target_os = "linux")]
fn parse_connected_wifi_device(line: &str) -> Option<&str> {
    let mut parts = line.splitn(3, ':');
    let device = parts.next()?;
    let kind = parts.next()?;
    let state = parts.next()?;
    (kind == "wifi" && state == "connected").then_some(device)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_wifi_password(_ssid: &str) -> Result<Zeroizing<String>, String> {
    Err("当前平台暂不支持自动共享 WiFi 凭据".to_string())
}

#[cfg(test)]
mod tests {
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
