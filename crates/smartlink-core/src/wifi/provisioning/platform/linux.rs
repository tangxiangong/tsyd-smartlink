//! 通过 NetworkManager 切换一次性热点连接并恢复先前的配置。

use super::super::{NetworkSnapshot, RestoreNetwork};

pub(in super::super) fn platform_current_network_snapshot()
-> Result<Option<NetworkSnapshot>, String> {
    crate::host::network_manager::current_wifi().map(|network| {
        network.map(|network| NetworkSnapshot {
            ssid: network.ssid,
            restore_id: network.profile_path,
        })
    })
}

pub(in super::super) fn platform_join_softap(
    ssid: &str,
    password: &str,
) -> Result<Option<String>, String> {
    let connection_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
    crate::host::network_manager::join_softap(ssid, password, &connection_name).map(Some)
}

pub(in super::super) fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    if let Some(original) = restore.original.as_ref() {
        crate::host::network_manager::activate_profile(&original.restore_id)
    } else if let Some(profile_id) = restore.temporary_profile_id.as_ref() {
        crate::host::network_manager::deactivate_profile(profile_id)
    } else {
        Ok(())
    }
}

pub(in super::super) fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let Some(profile_id) = restore.temporary_profile_id.as_ref() else {
        return Ok(());
    };
    crate::host::network_manager::delete_profile(profile_id)
}

pub(in super::super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    crate::host::network_manager::cleanup_profiles("TSYD SmartLink SoftAP ")
}
