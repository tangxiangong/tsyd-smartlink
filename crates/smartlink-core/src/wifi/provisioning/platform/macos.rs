//! 通过 CoreWLAN 切换网络，通过 networksetup 清理本次配网新增的热点配置。

use std::{
    process::{Command, Output, Stdio},
    time::Duration,
};

use super::super::{NetworkSnapshot, RestoreNetwork};

const COMMAND_TIMEOUT: Duration = Duration::from_secs(25);

fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("{action}失败：{error}"))?;
    let deadline = std::time::Instant::now() + COMMAND_TIMEOUT;
    loop {
        match child
            .try_wait()
            .map_err(|error| format!("{action}等待失败：{error}"))?
        {
            Some(_) => {
                return child
                    .wait_with_output()
                    .map_err(|error| format!("{action}读取结果失败：{error}"));
            }
            None if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{action}超时"));
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

fn require_command_success(output: Output, action: &str) -> Result<Output, String> {
    if output.status.success() {
        return Ok(output);
    }
    Err(format!(
        "{action} failed: status={:?} stderr={:?} stdout={:?}",
        output.status.code(),
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.stdout)
    ))
}

fn preferred_network_exists(interface_name: &str, ssid: &str) -> Result<bool, String> {
    let action = "读取 WiFi 自动加入配置";
    let preferred = require_command_success(
        command_output(
            Command::new("/usr/sbin/networksetup")
                .args(["-listpreferredwirelessnetworks", interface_name]),
            action,
        )?,
        action,
    )?;
    let networks = std::str::from_utf8(&preferred.stdout)
        .map_err(|error| format!("{action}结果无法识别：{error}"))?;
    Ok(networks.lines().any(|line| line.trim() == ssid))
}

pub(in super::super) fn platform_current_network_snapshot()
-> Result<Option<NetworkSnapshot>, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let interface_name = unsafe { interface.interfaceName() }
        .ok_or_else(|| "macOS 无法读取 WiFi 接口名称".to_string())?
        .to_string();
    Ok(unsafe { interface.ssid() }.map(|ssid| {
        let ssid = ssid.to_string();
        NetworkSnapshot {
            restore_id: interface_name,
            ssid,
        }
    }))
}

pub(in super::super) fn platform_join_softap(
    ssid: &str,
    password: &str,
) -> Result<Option<String>, String> {
    use objc2_core_wlan::CWWiFiClient;
    use objc2_foundation::NSString;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let network_name = NSString::from_str(ssid);
    let networks = unsafe { interface.scanForNetworksWithName_error(Some(&network_name)) }
        .map_err(|error| format!("没有扫描到设备热点“{ssid}”：{error}"))?;
    let network = networks
        .iter()
        .max_by_key(|network| unsafe { network.rssiValue() })
        .ok_or_else(|| format!("没有扫描到设备热点“{ssid}”"))?;
    let interface_name = unsafe { interface.interfaceName() }.map(|name| name.to_string());
    // 只能认领关联前明确不存在、成功关联后立即出现的同名配置。
    let was_missing = interface_name
        .as_deref()
        .is_some_and(|name| matches!(preferred_network_exists(name, ssid), Ok(false)));
    let password = NSString::from_str(password);
    unsafe { interface.associateToNetwork_password_error(&network, Some(&password)) }
        .map_err(|error| format!("加入设备热点“{ssid}”失败：{error}"))?;
    Ok(interface_name
        .filter(|name| was_missing && matches!(preferred_network_exists(name, ssid), Ok(true))))
}

pub(in super::super) fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    use objc2_core_wlan::CWWiFiClient;
    use objc2_foundation::NSString;

    let original = restore
        .original
        .as_ref()
        .ok_or_else(|| "没有可恢复的原 WiFi 网络".to_string())?;
    let original_password = restore
        .original_password
        .as_ref()
        .ok_or_else(|| "原 WiFi 系统凭据不可用".to_string())?;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let network_name = NSString::from_str(&original.ssid);
    let networks = unsafe { interface.scanForNetworksWithName_error(Some(&network_name)) }
        .map_err(|error| format!("没有扫描到原 WiFi 网络“{}”：{error}", original.ssid))?;
    let network = networks
        .iter()
        .max_by_key(|network| unsafe { network.rssiValue() })
        .ok_or_else(|| format!("没有扫描到原 WiFi 网络“{}”", original.ssid))?;
    let password = NSString::from_str(original_password.as_str());
    unsafe { interface.associateToNetwork_password_error(&network, Some(&password)) }
        .map_err(|error| format!("恢复原 WiFi 网络“{}”失败：{error}", original.ssid))
}

pub(in super::super) fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let Some(interface_name) = restore.temporary_profile_id.as_deref() else {
        return Ok(());
    };
    if !preferred_network_exists(interface_name, &restore.softap_ssid)? {
        return Ok(());
    }
    require_command_success(
        command_output(
            Command::new("/usr/sbin/networksetup").args([
                "-removepreferredwirelessnetwork",
                interface_name,
                &restore.softap_ssid,
            ]),
            "清理设备热点自动加入配置",
        )?,
        "清理设备热点自动加入配置",
    )
    .map(|_| ())
}

pub(in super::super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    // CoreWLAN 的已保存网络没有创建者标记，重启后无法区分用户保存的同名配置。
    Ok(())
}
