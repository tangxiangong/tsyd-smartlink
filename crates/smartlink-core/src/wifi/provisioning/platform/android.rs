use super::super::{NetworkSnapshot, RestoreNetwork};
use crate::host::android::call;
use crate::host::wifi::platform_current_wifi_network;

pub(in super::super) fn platform_current_network_snapshot()
-> Result<Option<NetworkSnapshot>, String> {
    Ok(
        platform_current_wifi_network()?.map(|network| NetworkSnapshot {
            restore_id: network.ssid.clone(),
            ssid: network.ssid,
        }),
    )
}

pub(in super::super) fn platform_join_softap(
    ssid: &str,
    password: &str,
) -> Result<Option<String>, String> {
    call("join", ssid, password)
}

pub(in super::super) fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    platform_forget_softap(restore)
}

pub(in super::super) fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    call("release", &restore.softap_ssid, "").map(|_| ())
}

pub(in super::super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    // ConnectivityManager releases the app's local-only request on process death.
    Ok(())
}
