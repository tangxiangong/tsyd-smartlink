//! 通过 NEHotspotConfigurationManager 切换 Wi-Fi：joinOnce 配置在移除后断开，
//! 系统自动回连此前的网络，因此恢复原网络不需要原网络的系统凭据。

use std::{sync::mpsc, time::Duration};

use block2::RcBlock;
use objc2::AllocAnyThread;
use objc2_foundation::{NSError, NSString};
use objc2_network_extension::{
    NEHotspotConfiguration, NEHotspotConfigurationError, NEHotspotConfigurationManager,
};
use smartlink_storage::diagnostics;

use super::super::{NetworkSnapshot, RestoreNetwork};

const APPLY_RESULT_TIMEOUT: Duration = Duration::from_secs(60);

pub(in super::super) fn platform_current_network_snapshot()
-> Result<Option<NetworkSnapshot>, String> {
    Ok(
        crate::host::wifi::ios_current_ssid()?.map(|ssid| NetworkSnapshot {
            ssid,
            restore_id: "en0".to_string(),
        }),
    )
}

pub(in super::super) fn platform_join_softap(
    ssid: &str,
    password: &str,
) -> Result<Option<String>, String> {
    let network_name = NSString::from_str(ssid);
    let configuration = unsafe {
        if password.is_empty() {
            NEHotspotConfiguration::initWithSSID(NEHotspotConfiguration::alloc(), &network_name)
        } else {
            let passphrase = NSString::from_str(password);
            NEHotspotConfiguration::initWithSSID_passphrase_isWEP(
                NEHotspotConfiguration::alloc(),
                &network_name,
                &passphrase,
                false,
            )
        }
    };
    apply_configuration(configuration)
}

pub(in super::super) fn platform_join_softap_prefix(
    prefix: &str,
    password: &str,
) -> Result<Option<String>, String> {
    let configuration = unsafe {
        NEHotspotConfiguration::initWithSSIDPrefix_passphrase_isWEP(
            NEHotspotConfiguration::alloc(),
            &NSString::from_str(prefix),
            &NSString::from_str(password),
            false,
        )
    };
    apply_configuration(configuration)
}

fn apply_configuration(
    configuration: objc2::rc::Retained<NEHotspotConfiguration>,
) -> Result<Option<String>, String> {
    unsafe { configuration.setJoinOnce(true) };

    let manager = unsafe { NEHotspotConfigurationManager::sharedManager() };
    let (tx, rx) = mpsc::sync_channel::<Option<String>>(1);
    let block = RcBlock::new(move |error: *mut NSError| {
        let message = unsafe { error.as_ref() }.and_then(|error| {
            let code = NEHotspotConfigurationError(error.code());
            match code {
                NEHotspotConfigurationError::UserDenied => Some("已取消加入设备热点".to_string()),
                NEHotspotConfigurationError::AlreadyAssociated => None,
                _ => {
                    let description = error.localizedDescription().to_string();
                    Some(format!("加入设备热点失败：{description}"))
                }
            }
        });
        let _ = tx.send(message);
    });
    unsafe { manager.applyConfiguration_completionHandler(&configuration, Some(&block)) };
    match rx.recv_timeout(APPLY_RESULT_TIMEOUT) {
        Ok(Some(message)) => Err(message),
        Ok(None) => Ok(None),
        Err(_) => Err("加入设备热点超时".to_string()),
    }
}

pub(in super::super) fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    // 移除 joinOnce 配置即断开设备热点，iOS 会自动回连此前的可用网络。
    platform_forget_softap(restore)
}

pub(in super::super) fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let manager = unsafe { NEHotspotConfigurationManager::sharedManager() };
    if let Some(prefix) = &restore.temporary_profile_id {
        unsafe { manager.removeConfigurationForSSID(&NSString::from_str(prefix)) };
    }
    let ssid = NSString::from_str(&restore.softap_ssid);
    unsafe { manager.removeConfigurationForSSID(&ssid) };
    Ok(())
}

pub(in super::super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    // joinOnce 配置在移除或重启后自动失效，iOS 也不提供可枚举的遗留配置。
    diagnostics::event(
        "INFO",
        "softap.cleanup.skipped",
        "reason=platform_join_once",
    );
    Ok(())
}
