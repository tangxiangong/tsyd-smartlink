//! 串行切换主机 Wi-Fi，管理临时热点配置和原网络恢复。

#[cfg(target_os = "ios")]
use smartlink_protocol::common::wifi::softap::SoftApIdentity;
use smartlink_storage::diagnostics;
use std::{
    sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use tokio::sync::Mutex;
use zeroize::Zeroizing;

use crate::host;

mod platform;
#[cfg(any(target_os = "windows", test))]
mod wlan_selection;

use platform::{
    platform_cleanup_stale_profiles, platform_current_network_snapshot, platform_forget_softap,
    platform_join_softap, platform_restore_network,
};

/*
 * WlanConnect 在 Windows 上只表示“请求已被接受”，关联、认证与 DHCP 都在之后
 * 异步完成；CoreWLAN 的 associateToNetwork 返回时关联已经建立。同一个时限在
 * 两端并不代表同一件事，因此 Windows 使用独立的切换窗口。
 */
#[cfg(any(not(target_os = "windows"), test))]
const NETWORK_CHANGE_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(any(target_os = "windows", test))]
const WINDOWS_NETWORK_CHANGE_TIMEOUT: Duration = Duration::from_secs(45);

#[cfg(target_os = "windows")]
const fn network_change_timeout() -> Duration {
    WINDOWS_NETWORK_CHANGE_TIMEOUT
}

#[cfg(not(target_os = "windows"))]
const fn network_change_timeout() -> Duration {
    NETWORK_CHANGE_TIMEOUT
}

const NETWORK_POLL_INTERVAL: Duration = Duration::from_millis(500);
const NETWORK_REJOIN_RETRY_INTERVAL: Duration = Duration::from_millis(500);
const PROVISIONING_CANCELLED: &str = "已取消 WiFi 配网";

#[derive(Debug, Clone, PartialEq, Eq)]
struct NetworkSnapshot {
    ssid: String,
    restore_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RestoreNetwork {
    original: Option<NetworkSnapshot>,
    original_password: Option<Zeroizing<String>>,
    softap_ssid: String,
    temporary_profile_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NetworkExpectation<'a> {
    ExactSsid(&'a str),
    #[cfg(target_os = "ios")]
    ProductHotspotOutsideOriginal(&'a str),
    ConnectedOutsideSoftap(&'a str),
}

#[derive(Default)]
pub struct WifiProvisioningState {
    generation: AtomicU64,
    operation: Mutex<()>,
    restore_network: StdMutex<Option<RestoreNetwork>>,
    stale_cleanup_complete: AtomicBool,
    exit_cleanup_started: Arc<AtomicBool>,
}

impl WifiProvisioningState {
    fn begin(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    fn cancel(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::Acquire) == generation
            && !self.exit_cleanup_started.load(Ordering::Acquire)
    }

    fn restore_network(&self) -> Result<Option<RestoreNetwork>, String> {
        self.restore_network
            .lock()
            .map(|value| value.clone())
            .map_err(|_| "WiFi 恢复状态不可用".to_string())
    }

    fn set_restore_network(&self, value: Option<RestoreNetwork>) -> Result<(), String> {
        *self
            .restore_network
            .lock()
            .map_err(|_| "WiFi 恢复状态不可用".to_string())? = value;
        Ok(())
    }

    fn set_temporary_profile(&self, profile_id: Option<String>) -> Result<(), String> {
        let mut restore = self
            .restore_network
            .lock()
            .map_err(|_| "WiFi 恢复状态不可用".to_string())?;
        let restore = restore
            .as_mut()
            .ok_or_else(|| "设备热点恢复状态已经失效".to_string())?;
        restore.temporary_profile_id = profile_id;
        Ok(())
    }

    pub fn begin_exit_cleanup(&self) -> bool {
        // 持锁的切换可能还在读取原网络，退出也要取消并等待这次操作。
        self.exit_cleanup_started
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }
}

pub(crate) async fn join_softap_with_password(
    state: &WifiProvisioningState,
    ssid: String,
    password: Zeroizing<String>,
    original_ssid: String,
    original_password: Zeroizing<String>,
) -> Result<(), String> {
    join_softap(
        state,
        ssid,
        password,
        original_ssid,
        original_password,
        SoftApJoin::Exact,
    )
    .await
    .map(|_| ())
}

#[cfg(target_os = "ios")]
pub(crate) async fn join_softap_by_prefix(
    state: &WifiProvisioningState,
    pairing_pin: &str,
    original_ssid: String,
    original_password: Zeroizing<String>,
) -> Result<String, String> {
    join_softap(
        state,
        SoftApIdentity::SSID_PREFIX.to_owned(),
        SoftApIdentity::psk_from_pin(pairing_pin),
        original_ssid,
        original_password,
        SoftApJoin::Prefix,
    )
    .await
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SoftApJoin {
    Exact,
    #[cfg(target_os = "ios")]
    Prefix,
}

async fn join_softap(
    state: &WifiProvisioningState,
    ssid: String,
    password: Zeroizing<String>,
    original_ssid: String,
    original_password: Zeroizing<String>,
    selection: SoftApJoin,
) -> Result<String, String> {
    if state.exit_cleanup_started.load(Ordering::Acquire) {
        return Err(PROVISIONING_CANCELLED.into());
    }
    let started_at = tokio::time::Instant::now();
    diagnostics::event(
        "INFO",
        "softap.platform_join.started",
        &format!("softap_ssid={ssid:?} original_ssid={original_ssid:?}"),
    );
    cleanup_stale_profiles_once(state).await?;
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "另一个 WiFi 切换操作正在执行".to_string())?;
    let generation = state.begin();
    ensure_current(state, generation)?;

    host::wifi::ensure_wifi_info_access().await?;
    let reported_ssid = host::wifi::current_wifi_ssid_optional().await?;
    let current = current_network_snapshot().await?;
    diagnostics::event(
        "INFO",
        "softap.platform_join.snapshot",
        &format!(
            "reported_ssid={reported_ssid:?} system_ssid={:?}",
            current.as_ref().map(|network| network.ssid.as_str())
        ),
    );
    if reported_ssid.as_deref() != current.as_ref().map(|network| network.ssid.as_str()) {
        return Err("无法可靠保存当前 WiFi 的系统恢复信息，未切换设备热点".to_string());
    }
    if current.as_ref().map(|network| network.ssid.as_str()) != Some(original_ssid.as_str()) {
        return Err("当前 WiFi 已变化，未使用不匹配的系统凭据切换设备热点".to_string());
    }
    if current
        .as_ref()
        .is_some_and(|network| network.ssid != ssid && network.restore_id.is_empty())
    {
        return Err("当前 WiFi 没有可恢复的系统配置，未切换设备热点".to_string());
    }
    ensure_current(state, generation)?;

    if let Some(restore) = state.restore_network()? {
        if selection == SoftApJoin::Exact
            && restore.softap_ssid == ssid
            && current.as_ref().is_some_and(|network| network.ssid == ssid)
        {
            return Ok(ssid);
        }
        return Err("请先断开当前设备热点并恢复原网络".to_string());
    }

    if selection == SoftApJoin::Exact
        && current.as_ref().is_some_and(|network| network.ssid == ssid)
    {
        state.set_restore_network(Some(RestoreNetwork {
            original: None,
            original_password: None,
            softap_ssid: ssid.clone(),
            temporary_profile_id: None,
        }))?;
        return Ok(ssid);
    }

    let restore = RestoreNetwork {
        original: current,
        original_password: Some(original_password),
        softap_ssid: ssid.clone(),
        temporary_profile_id: None,
    };
    state.set_restore_network(Some(restore.clone()))?;
    ensure_current(state, generation)?;

    /*
     * CoreWLAN 的定向扫描可能在前一次全量扫描刚找到热点后瞬时返回空集合。
     * 这不是热点消失的可靠证据：在同一个恢复事务和固定总时限内重新扫描并关联，
     * 直到 API 接受连接或时限到达。整个循环每次都会检查 generation，取消操作
     * 不会在后台继续切换系统 WiFi。
     */
    let join_deadline = tokio::time::Instant::now() + network_change_timeout();
    let mut join_attempt = 0u32;
    let mut last_join_error = format!("没有扫描到设备热点“{ssid}”");
    let temporary_profile_id = loop {
        if let Err(error) = ensure_current(state, generation) {
            return Err(restore_after_failure(state, &restore, error).await);
        }
        if tokio::time::Instant::now() >= join_deadline {
            diagnostics::event(
                "ERROR",
                "softap.platform_join.api_failed",
                &format!(
                    "softap_ssid={ssid:?} attempts={join_attempt} elapsed_ms={} raw_error={last_join_error:?}",
                    started_at.elapsed().as_millis()
                ),
            );
            return Err(restore_after_failure(state, &restore, last_join_error).await);
        }

        join_attempt = join_attempt.saturating_add(1);
        let join_ssid = ssid.clone();
        let join_password = password.clone();
        let exit_cleanup = Arc::clone(&state.exit_cleanup_started);
        let join_result = tokio::task::spawn_blocking(move || {
            // 任务排队期间可能发起退出，实际调用系统接口前再检查一次。
            if exit_cleanup.load(Ordering::Acquire) {
                return Err(PROVISIONING_CANCELLED.into());
            }
            match selection {
                SoftApJoin::Exact => platform_join_softap(&join_ssid, &join_password),
                #[cfg(target_os = "ios")]
                SoftApJoin::Prefix => {
                    platform::platform_join_softap_prefix(&join_ssid, &join_password)
                }
            }
        })
        .await
        .map_err(|_| "加入设备热点的任务异常结束".to_string())
        .and_then(|result| result);
        match join_result {
            Ok(profile_id) => {
                diagnostics::event(
                    "INFO",
                    "softap.platform_join.api_succeeded",
                    &format!(
                        "softap_ssid={ssid:?} attempts={join_attempt} elapsed_ms={}",
                        started_at.elapsed().as_millis()
                    ),
                );
                break profile_id;
            }
            // A mobile join belongs to one system consent dialog. A declined or
            // expired request must return control before another request is made.
            Err(error) if cfg!(any(target_os = "android", target_os = "ios")) => {
                return Err(restore_after_failure(state, &restore, error).await);
            }
            Err(error) => last_join_error = error,
        }
        diagnostics::event(
            "WARN",
            "softap.platform_join.api_retry",
            &format!(
                "softap_ssid={ssid:?} attempt={join_attempt} elapsed_ms={} raw_error={last_join_error:?}",
                started_at.elapsed().as_millis()
            ),
        );
        let remaining = join_deadline.saturating_duration_since(tokio::time::Instant::now());
        if !remaining.is_zero() {
            tokio::time::sleep(remaining.min(NETWORK_REJOIN_RETRY_INTERVAL)).await;
        }
    };
    state.set_temporary_profile(temporary_profile_id)?;

    if let Err(error) = ensure_current(state, generation) {
        let restore = state.restore_network()?.unwrap_or(restore);
        return Err(restore_after_failure(state, &restore, error).await);
    }
    let expectation = match selection {
        SoftApJoin::Exact => NetworkExpectation::ExactSsid(&ssid),
        #[cfg(target_os = "ios")]
        SoftApJoin::Prefix => NetworkExpectation::ProductHotspotOutsideOriginal(&original_ssid),
    };
    let associated_ssid = match wait_for_network(expectation, Some((state, generation))).await {
        Ok(associated_ssid) => associated_ssid,
        Err(error) => {
            diagnostics::event(
                "ERROR",
                "softap.platform_join.confirm_failed",
                &format!(
                    "softap_ssid={ssid:?} elapsed_ms={} raw_error={error:?}",
                    started_at.elapsed().as_millis()
                ),
            );
            let restore = state.restore_network()?.unwrap_or(restore);
            return Err(restore_after_failure(state, &restore, error).await);
        }
    };
    #[cfg(target_os = "ios")]
    if selection == SoftApJoin::Prefix {
        // Keep both the applied configuration key and the verified network for disassociation.
        state.set_restore_network(Some(RestoreNetwork {
            softap_ssid: associated_ssid.clone(),
            temporary_profile_id: Some(ssid.clone()),
            ..restore.clone()
        }))?;
    }
    diagnostics::event(
        "INFO",
        "softap.platform_join.confirmed",
        &format!(
            "softap_ssid={ssid:?} elapsed_ms={}",
            started_at.elapsed().as_millis()
        ),
    );
    if let Err(error) = ensure_current(state, generation) {
        let restore = state.restore_network()?.unwrap_or(restore);
        return Err(restore_after_failure(state, &restore, error).await);
    }

    Ok(associated_ssid)
}

pub(crate) fn cancel_platform_operation(state: &WifiProvisioningState) {
    state.cancel();
}

pub(crate) fn network_restore_pending(state: &WifiProvisioningState) -> bool {
    state
        .restore_network
        .lock()
        .map_or(true, |restore| restore.is_some())
}

pub(crate) async fn restore_onboarding_network(
    state: &WifiProvisioningState,
) -> Result<(), String> {
    diagnostics::event(
        "INFO",
        "softap.platform_restore.started",
        "reason=onboarding",
    );
    let _operation = state.operation.lock().await;
    let result = restore_saved_network(state).await;
    match &result {
        Ok(()) => diagnostics::event(
            "INFO",
            "softap.platform_restore.completed",
            "reason=onboarding",
        ),
        Err(raw_error) => diagnostics::event(
            "ERROR",
            "softap.platform_restore.failed",
            &format!("reason=onboarding raw_error={raw_error:?}"),
        ),
    }
    result
}

pub async fn restore_on_exit(state: &WifiProvisioningState) -> Result<(), String> {
    state.cancel();
    let _operation = state.operation.lock().await;
    restore_saved_network(state).await
}

pub async fn cleanup_stale_profiles_once(state: &WifiProvisioningState) -> Result<(), String> {
    if state.stale_cleanup_complete.load(Ordering::Acquire) {
        return Ok(());
    }
    let _operation = state.operation.lock().await;
    if state.stale_cleanup_complete.load(Ordering::Acquire) {
        return Ok(());
    }
    tokio::task::spawn_blocking(platform_cleanup_stale_profiles)
        .await
        .map_err(|_| "清理过期设备热点配置的任务异常结束".to_string())??;
    state.stale_cleanup_complete.store(true, Ordering::Release);
    Ok(())
}

async fn current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    tokio::task::spawn_blocking(platform_current_network_snapshot)
        .await
        .map_err(|_| "读取当前 WiFi 恢复信息的任务异常结束".to_string())?
}

async fn wait_for_network(
    expectation: NetworkExpectation<'_>,
    cancellation: Option<(&WifiProvisioningState, u64)>,
) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + network_change_timeout();
    loop {
        if let Some((state, generation)) = cancellation {
            ensure_current(state, generation)?;
        }
        let current = current_network_snapshot().await?;
        if let Some(current) =
            current.filter(|network| network_matches_expectation(Some(network), expectation))
        {
            return Ok(current.ssid);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(match expectation {
                NetworkExpectation::ExactSsid(expected) => {
                    format!("电脑未能切换到 WiFi 网络“{expected}”")
                }
                #[cfg(target_os = "ios")]
                NetworkExpectation::ProductHotspotOutsideOriginal(_) => {
                    "手机未能加入设备热点".to_string()
                }
                NetworkExpectation::ConnectedOutsideSoftap(_) => {
                    "电脑未能恢复到可用 WiFi 网络".to_string()
                }
            });
        }
        tokio::time::sleep(NETWORK_POLL_INTERVAL).await;
    }
}

fn network_matches_expectation(
    current: Option<&NetworkSnapshot>,
    expectation: NetworkExpectation<'_>,
) -> bool {
    match expectation {
        NetworkExpectation::ExactSsid(expected) => {
            current.is_some_and(|network| network.ssid == expected)
        }
        #[cfg(target_os = "ios")]
        NetworkExpectation::ProductHotspotOutsideOriginal(original) => {
            current.is_some_and(|network| {
                network.ssid != original && SoftApIdentity::from_ssid(&network.ssid).is_ok()
            })
        }
        NetworkExpectation::ConnectedOutsideSoftap(softap_ssid) => {
            current.is_some_and(|network| network.ssid != softap_ssid)
        }
    }
}

fn ensure_current(state: &WifiProvisioningState, generation: u64) -> Result<(), String> {
    state
        .is_current(generation)
        .then_some(())
        .ok_or_else(|| PROVISIONING_CANCELLED.to_string())
}

async fn restore_after_failure(
    state: &WifiProvisioningState,
    restore: &RestoreNetwork,
    primary_error: String,
) -> String {
    match restore_network(restore).await {
        Ok(()) => {
            let _ = state.set_restore_network(None);
            primary_error
        }
        Err(restore_error) => {
            format!("{primary_error}；原 WiFi 自动恢复失败：{restore_error}")
        }
    }
}

async fn restore_saved_network(state: &WifiProvisioningState) -> Result<(), String> {
    let Some(restore) = state.restore_network()? else {
        return Ok(());
    };
    restore_network(&restore).await?;
    state.set_restore_network(None)
}

async fn restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    let started_at = tokio::time::Instant::now();
    diagnostics::event(
        "INFO",
        "softap.platform_restore.network_started",
        &format!(
            "original_ssid={:?} softap_ssid={:?}",
            restore
                .original
                .as_ref()
                .map(|network| network.ssid.as_str()),
            restore.softap_ssid
        ),
    );
    let expectation = match restore.original.as_ref() {
        Some(original) => NetworkExpectation::ExactSsid(&original.ssid),
        None => NetworkExpectation::ConnectedOutsideSoftap(&restore.softap_ssid),
    };
    if !network_matches_expectation(current_network_snapshot().await?.as_ref(), expectation) {
        let restore_for_platform = restore.clone();
        tokio::task::spawn_blocking(move || platform_restore_network(&restore_for_platform))
            .await
            .map_err(|_| "恢复原 WiFi 网络的任务异常结束".to_string())??;
        wait_for_network(expectation, None).await?;
    }
    let restore_for_cleanup = restore.clone();
    let result = tokio::task::spawn_blocking(move || platform_forget_softap(&restore_for_cleanup))
        .await
        .map_err(|error| format!("清理设备热点配置的任务异常结束: {error:?}"))?;
    match &result {
        Ok(()) => diagnostics::event(
            "INFO",
            "softap.platform_restore.network_completed",
            &format!("elapsed_ms={}", started_at.elapsed().as_millis()),
        ),
        Err(raw_error) => diagnostics::event(
            "ERROR",
            "softap.platform_restore.cleanup_failed",
            &format!(
                "elapsed_ms={} raw_error={raw_error:?}",
                started_at.elapsed().as_millis()
            ),
        ),
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    /// WlanConnect 只表示“请求已被接受”，Windows 需要更长的关联与 DHCP 窗口。
    #[test]
    fn windows_uses_a_longer_network_change_window_than_the_shared_default() {
        assert!(
            WINDOWS_NETWORK_CHANGE_TIMEOUT > NETWORK_CHANGE_TIMEOUT,
            "Windows 的切换窗口必须长于 macOS/Linux 使用的关联即时生效窗口"
        );
        #[cfg(target_os = "windows")]
        assert_eq!(network_change_timeout(), WINDOWS_NETWORK_CHANGE_TIMEOUT);
        #[cfg(not(target_os = "windows"))]
        assert_eq!(network_change_timeout(), NETWORK_CHANGE_TIMEOUT);
    }

    #[test]
    fn cancellation_invalidates_the_active_generation() {
        let state = WifiProvisioningState::default();
        let generation = state.begin();
        assert!(state.is_current(generation));
        state.cancel();
        assert!(!state.is_current(generation));
    }

    #[test]
    fn exit_waits_for_a_switch_without_a_saved_restore_network() {
        crate::desktop::host::async_runtime::block_on(async {
            let state = WifiProvisioningState::default();
            let operation = state.operation.lock().await;
            let generation = state.begin();
            assert!(state.restore_network().unwrap().is_none());

            assert!(state.begin_exit_cleanup());
            assert!(!state.begin_exit_cleanup());
            assert!(ensure_current(&state, generation).is_err());

            let exit = restore_on_exit(&state);
            tokio::pin!(exit);
            assert!(futures::poll!(exit.as_mut()).is_pending());
            drop(operation);
            exit.await.unwrap();

            let next_generation = state.begin();
            assert!(ensure_current(&state, next_generation).is_err());
        });
    }

    #[test]
    fn restore_without_saved_origin_requires_another_connected_network() {
        let softap = NetworkSnapshot {
            ssid: "TSYD-ABCDEF-SETUP".to_string(),
            restore_id: "en0".to_string(),
        };
        let normal = NetworkSnapshot {
            ssid: "Office WiFi".to_string(),
            restore_id: "en0".to_string(),
        };
        let expectation = NetworkExpectation::ConnectedOutsideSoftap("TSYD-ABCDEF-SETUP");

        assert!(!network_matches_expectation(None, expectation));
        assert!(!network_matches_expectation(Some(&softap), expectation));
        assert!(network_matches_expectation(Some(&normal), expectation));
    }

    #[test]
    fn exact_network_expectation_does_not_accept_an_unrelated_connection() {
        let current = NetworkSnapshot {
            ssid: "Office WiFi".to_string(),
            restore_id: "en0".to_string(),
        };

        assert!(network_matches_expectation(
            Some(&current),
            NetworkExpectation::ExactSsid("Office WiFi")
        ));
        assert!(!network_matches_expectation(
            Some(&current),
            NetworkExpectation::ExactSsid("Guest WiFi")
        ));
    }

    #[test]
    fn operation_mutex_and_restore_state_serialize_network_changes() {
        let state = WifiProvisioningState::default();
        let operation = state.operation.try_lock().unwrap();
        assert!(state.operation.try_lock().is_err());

        state
            .set_restore_network(Some(RestoreNetwork {
                original: Some(NetworkSnapshot {
                    ssid: "Office".to_string(),
                    restore_id: "saved-office-profile".to_string(),
                }),
                original_password: Some(Zeroizing::new("office-password".to_string())),
                softap_ssid: "TS-3003E00000001".to_string(),
                temporary_profile_id: None,
            }))
            .unwrap();
        state
            .set_temporary_profile(Some("temporary-softap-profile".to_string()))
            .unwrap();
        assert_eq!(
            state
                .restore_network()
                .unwrap()
                .unwrap()
                .temporary_profile_id
                .as_deref(),
            Some("temporary-softap-profile")
        );

        drop(operation);
        assert!(state.operation.try_lock().is_ok());
        assert!(state.begin_exit_cleanup());
        assert!(!state.begin_exit_cleanup());
    }
}
