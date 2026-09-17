#[cfg(target_os = "macos")]
use std::process::{Command, Output, Stdio};
use std::{
    sync::{
        Mutex as StdMutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use tauri::AppHandle;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

use crate::host_wifi;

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
#[cfg(target_os = "macos")]
const COMMAND_TIMEOUT: Duration = Duration::from_secs(25);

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
    ConnectedOutsideSoftap(&'a str),
}

#[derive(Default)]
pub struct WifiProvisioningState {
    generation: AtomicU64,
    operation: Mutex<()>,
    restore_network: StdMutex<Option<RestoreNetwork>>,
    stale_cleanup_complete: AtomicBool,
    exit_cleanup_started: AtomicBool,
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
        let has_restore = self
            .restore_network
            .lock()
            .is_ok_and(|restore| restore.is_some());
        has_restore
            && self
                .exit_cleanup_started
                .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
    }
}

pub(crate) async fn join_softap_with_password(
    app: &AppHandle,
    state: &WifiProvisioningState,
    ssid: String,
    password: Zeroizing<String>,
    original_ssid: String,
    original_password: Zeroizing<String>,
) -> Result<(), String> {
    let started_at = tokio::time::Instant::now();
    crate::diagnostic_log::event(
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

    host_wifi::ensure_wifi_info_access(app).await?;
    let reported_ssid = host_wifi::current_wifi_ssid_optional(app).await?;
    let current = current_network_snapshot().await?;
    crate::diagnostic_log::event(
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
        if restore.softap_ssid == ssid
            && current.as_ref().is_some_and(|network| network.ssid == ssid)
        {
            return Ok(());
        }
        return Err("请先断开当前设备热点并恢复原网络".to_string());
    }

    if current.as_ref().is_some_and(|network| network.ssid == ssid) {
        state.set_restore_network(Some(RestoreNetwork {
            original: None,
            original_password: None,
            softap_ssid: ssid.clone(),
            temporary_profile_id: None,
        }))?;
        return Ok(());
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
            crate::diagnostic_log::event(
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
        let join_result =
            tokio::task::spawn_blocking(move || platform_join_softap(&join_ssid, &join_password))
                .await
                .map_err(|_| "加入设备热点的任务异常结束".to_string())
                .and_then(|result| result);
        match join_result {
            Ok(profile_id) => {
                crate::diagnostic_log::event(
                    "INFO",
                    "softap.platform_join.api_succeeded",
                    &format!(
                        "softap_ssid={ssid:?} attempts={join_attempt} elapsed_ms={}",
                        started_at.elapsed().as_millis()
                    ),
                );
                break profile_id;
            }
            Err(error) => last_join_error = error,
        }
        crate::diagnostic_log::event(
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
    if let Err(error) = wait_for_network(
        NetworkExpectation::ExactSsid(&ssid),
        Some((state, generation)),
    )
    .await
    {
        crate::diagnostic_log::event(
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
    crate::diagnostic_log::event(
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

    Ok(())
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
    crate::diagnostic_log::event(
        "INFO",
        "softap.platform_restore.started",
        "reason=onboarding",
    );
    let _operation = state.operation.lock().await;
    let result = restore_saved_network(state).await;
    match &result {
        Ok(()) => crate::diagnostic_log::event(
            "INFO",
            "softap.platform_restore.completed",
            "reason=onboarding",
        ),
        Err(raw_error) => crate::diagnostic_log::event(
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
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + network_change_timeout();
    loop {
        if let Some((state, generation)) = cancellation {
            ensure_current(state, generation)?;
        }
        let current = current_network_snapshot().await?;
        if network_matches_expectation(current.as_ref(), expectation) {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(match expectation {
                NetworkExpectation::ExactSsid(expected) => {
                    format!("电脑未能切换到 WiFi 网络“{expected}”")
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
        NetworkExpectation::ConnectedOutsideSoftap(softap_ssid) => {
            current.is_some_and(|network| network.ssid != softap_ssid)
        }
    }
}

fn ensure_current(state: &WifiProvisioningState, generation: u64) -> Result<(), String> {
    state
        .is_current(generation)
        .then_some(())
        .ok_or_else(|| "已取消 WiFi 配网".to_string())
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
    crate::diagnostic_log::event(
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
        Ok(()) => crate::diagnostic_log::event(
            "INFO",
            "softap.platform_restore.network_completed",
            &format!("elapsed_ms={}", started_at.elapsed().as_millis()),
        ),
        Err(raw_error) => crate::diagnostic_log::event(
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

#[cfg(target_os = "macos")]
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

#[cfg(target_os = "macos")]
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

#[cfg(target_os = "macos")]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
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

#[cfg(target_os = "macos")]
fn platform_join_softap(ssid: &str, password: &str) -> Result<Option<String>, String> {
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
    let password = NSString::from_str(password);
    unsafe { interface.associateToNetwork_password_error(&network, Some(&password)) }
        .map_err(|error| format!("加入设备热点“{ssid}”失败：{error}"))?;
    Ok(None)
}

#[cfg(target_os = "macos")]
fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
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
    let association =
        unsafe { interface.associateToNetwork_password_error(&network, Some(&password)) }
            .map_err(|error| format!("恢复原 WiFi 网络“{}”失败：{error}", original.ssid));
    let forget = platform_forget_softap(restore);
    association?;
    forget
}

#[cfg(target_os = "macos")]
fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let interface_name = restore
        .original
        .as_ref()
        .map(|network| network.restore_id.as_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("en0");
    let preferred = require_command_success(
        command_output(
            Command::new("/usr/sbin/networksetup")
                .args(["-listpreferredwirelessnetworks", interface_name]),
            "读取 WiFi 自动加入配置",
        )?,
        "读取 WiFi 自动加入配置",
    )?;
    if !String::from_utf8_lossy(&preferred.stdout)
        .lines()
        .any(|line| line.trim() == restore.softap_ssid)
    {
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

#[cfg(target_os = "macos")]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let interface_name = unsafe { interface.interfaceName() }
        .ok_or_else(|| "macOS 无法读取 WiFi 接口名称".to_string())?
        .to_string();
    let output = require_command_success(
        command_output(
            Command::new("/usr/sbin/networksetup")
                .args(["-listpreferredwirelessnetworks", &interface_name]),
            "读取 WiFi 自动加入配置",
        )?,
        "读取 WiFi 自动加入配置",
    )?;
    for ssid in String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|ssid| ssid.starts_with("TS-") && ssid.ends_with("-SETUP"))
    {
        require_command_success(
            command_output(
                Command::new("/usr/sbin/networksetup").args([
                    "-removepreferredwirelessnetwork",
                    &interface_name,
                    ssid,
                ]),
                "清理遗留设备热点自动加入配置",
            )?,
            "清理遗留设备热点自动加入配置",
        )?;
    }
    Ok(())
}

/// Windows 会同时枚举 “Microsoft Wi-Fi Direct Virtual Adapter” 之类不能承载设备
/// 热点关联的虚拟 WLAN 接口。描述文本随系统和驱动本地化变化，因此它只作为兜底判据。
#[cfg(any(target_os = "windows", test))]
fn looks_virtual_wlan_adapter(description: &str) -> bool {
    let description = description.to_ascii_lowercase();
    description.contains("virtual") || description.contains("hosted network")
}

/// 选择承载设备热点的 WLAN 接口，返回 `interfaces` 中的下标。
///
/// `WlanEnumInterfaces` 不保证物理网卡排在前面，`dwIndex` 也不是接口选择依据；真正
/// 决定 `WlanConnect` 目标的是 `InterfaceGuid`。因此优先选择能看到目标 SSID 的接口，
/// 其次排除虚拟适配器，最后才退回枚举顺序。该判据与平台无关，独立于 WLAN 句柄以便
/// 在任意主机上验证。
#[cfg(any(target_os = "windows", test))]
fn select_wlan_interface(
    descriptions: &[String],
    visible_ssids: &[Vec<String>],
    ssid: &str,
) -> Option<usize> {
    if let Some(index) = descriptions.iter().enumerate().position(|(index, _)| {
        visible_ssids
            .get(index)
            .is_some_and(|visible| visible.iter().any(|value| value == ssid))
    }) {
        return Some(index);
    }
    descriptions
        .iter()
        .position(|description| !looks_virtual_wlan_adapter(description))
        .or(if descriptions.is_empty() {
            None
        } else {
            Some(0)
        })
}

#[cfg(target_os = "windows")]
mod windows_wlan {
    use std::{ffi::c_void, mem, ptr, slice};

    use windows_sys::Win32::{
        Foundation::{ERROR_ACCESS_DENIED, HANDLE},
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_AVAILABLE_NETWORK_LIST, WLAN_CONNECTION_ATTRIBUTES,
            WLAN_CONNECTION_PARAMETERS, WLAN_INTERFACE_INFO, WlanCloseHandle, WlanConnect,
            WlanDisconnect, WlanEnumInterfaces, WlanFreeMemory, WlanGetAvailableNetworkList,
            WlanOpenHandle, WlanQueryInterface, dot11_BSS_type_infrastructure,
            wlan_connection_mode_profile, wlan_connection_mode_temporary_profile,
            wlan_interface_state_connected, wlan_intf_opcode_current_connection,
        },
    };
    use zeroize::{Zeroize, Zeroizing};

    use super::{NetworkSnapshot, windows_wifi_profile};

    const ERROR_SUCCESS: u32 = 0;
    const PROFILE_ID_SEPARATOR: char = '\u{1f}';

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

    fn result_code(code: u32, action: &str) -> Result<(), String> {
        (code == ERROR_SUCCESS)
            .then_some(())
            .ok_or_else(|| format!("{action}失败（Windows 错误 {code}）"))
    }

    fn open() -> Result<Handle, String> {
        let mut negotiated = 0;
        let mut handle = ptr::null_mut();
        result_code(
            unsafe {
                WlanOpenHandle(
                    WLAN_API_VERSION_2_0,
                    ptr::null(),
                    &mut negotiated,
                    &mut handle,
                )
            },
            "打开 Windows WiFi 服务",
        )?;
        Ok(Handle(handle))
    }

    fn interfaces(handle: &Handle) -> Result<Vec<WLAN_INTERFACE_INFO>, String> {
        let mut list = ptr::null_mut();
        result_code(
            unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut list) },
            "枚举 Windows WiFi 接口",
        )?;
        let memory = WlanMemory(list.cast());
        let list = unsafe { &*list };
        let items = unsafe {
            slice::from_raw_parts(list.InterfaceInfo.as_ptr(), list.dwNumberOfItems as usize)
        }
        .to_vec();
        drop(memory);
        Ok(items)
    }

    fn utf16(value: &[u16]) -> String {
        let length = value
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(value.len());
        String::from_utf16_lossy(&value[..length])
    }

    fn wide(value: &str) -> Zeroizing<Vec<u16>> {
        let mut value = Zeroizing::new(value.encode_utf16().collect::<Vec<_>>());
        value.push(0);
        value
    }

    fn interface_key(interface: &WLAN_INTERFACE_INFO) -> String {
        let data = interface.InterfaceGuid.data4;
        format!(
            "{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
            interface.InterfaceGuid.data1,
            interface.InterfaceGuid.data2,
            interface.InterfaceGuid.data3,
            data[0],
            data[1],
            data[2],
            data[3],
            data[4],
            data[5],
            data[6],
            data[7],
        )
    }

    fn interface_id(interface: &WLAN_INTERFACE_INFO) -> String {
        utf16(&interface.strInterfaceDescription)
    }

    /// 读取接口缓存的可见网络；权限不足或接口不可用时返回空集合，由调用方兜底。
    fn visible_ssids(handle: &Handle, interface: &WLAN_INTERFACE_INFO) -> Vec<String> {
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
            return Vec::new();
        }
        let memory = WlanMemory(list.cast());
        let list = unsafe { &*list };
        let networks =
            unsafe { slice::from_raw_parts(list.Network.as_ptr(), list.dwNumberOfItems as usize) };
        let result = networks
            .iter()
            .filter_map(|network| ssid(&network.dot11Ssid))
            .collect();
        drop(memory);
        result
    }

    /// 选择承载设备热点的 WLAN 接口。
    ///
    /// `WlanEnumInterfaces` 不保证物理网卡排在前面，`dwIndex` 也不是接口选择依据；
    /// 真正决定 `WlanConnect` 目标的是 `InterfaceGuid`。因此优先选择能看到目标 SSID
    /// 的接口，其次排除虚拟适配器，最后才退回枚举顺序。
    fn select_interface(
        handle: &Handle,
        interfaces: &[WLAN_INTERFACE_INFO],
        ssid: &str,
    ) -> Option<WLAN_INTERFACE_INFO> {
        let descriptions = interfaces.iter().map(interface_id).collect::<Vec<String>>();
        let visible = interfaces
            .iter()
            .map(|interface| visible_ssids(handle, interface))
            .collect::<Vec<Vec<String>>>();
        super::select_wlan_interface(&descriptions, &visible, ssid).map(|index| interfaces[index])
    }

    fn encode_profile_id(interface: &WLAN_INTERFACE_INFO, profile_name: &str) -> String {
        format!(
            "{}{PROFILE_ID_SEPARATOR}{profile_name}",
            interface_key(interface)
        )
    }

    fn decode_profile_id(value: &str) -> Result<(&str, &str), String> {
        value
            .split_once(PROFILE_ID_SEPARATOR)
            .ok_or_else(|| "Windows WiFi 恢复配置缺少接口标识".to_string())
    }

    fn ssid(value: &windows_sys::Win32::NetworkManagement::WiFi::DOT11_SSID) -> Option<String> {
        let length = usize::try_from(value.uSSIDLength).ok()?;
        let bytes = value.ucSSID.get(..length)?;
        std::str::from_utf8(bytes).ok().map(str::to_string)
    }

    pub(super) fn current_network() -> Result<Option<NetworkSnapshot>, String> {
        let handle = open()?;
        for interface in interfaces(&handle)? {
            if interface.isState != wlan_interface_state_connected {
                continue;
            }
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
                return Err(super::super::host_wifi::wlan_access_denied_error());
            }
            if code != ERROR_SUCCESS {
                return Err(format!(
                    "读取 Windows 当前 WiFi 连接失败（Windows 错误 {code}）"
                ));
            }
            let memory = WlanMemory(data);
            if (size as usize) < mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                return Err("Windows WiFi 连接信息长度无效".to_string());
            }
            let attributes = unsafe { &*data.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
            let Some(ssid) = ssid(&attributes.wlanAssociationAttributes.dot11Ssid) else {
                return Err("Windows 当前 WiFi 名称无效".to_string());
            };
            let profile_name = utf16(&attributes.strProfileName);
            let restore_id = if profile_name.is_empty() {
                String::new()
            } else {
                encode_profile_id(&interface, &profile_name)
            };
            drop(memory);
            return Ok(Some(NetworkSnapshot { ssid, restore_id }));
        }
        Ok(None)
    }

    fn connect(
        handle: &Handle,
        interface: &WLAN_INTERFACE_INFO,
        mode: i32,
        profile: &[u16],
        action: &str,
    ) -> Result<(), String> {
        let parameters = WLAN_CONNECTION_PARAMETERS {
            wlanConnectionMode: mode,
            strProfile: profile.as_ptr(),
            pDot11Ssid: ptr::null_mut(),
            pDesiredBssidList: ptr::null_mut(),
            // profile 的 connectionType 是 ESS（infrastructure）。该字段必须与
            // profile 一致；WLAN_CONNECTION_PARAMETERS 明确要求两者相同。
            dot11BssType: dot11_BSS_type_infrastructure,
            dwFlags: 0,
        };
        result_code(
            unsafe { WlanConnect(handle.0, &interface.InterfaceGuid, &parameters, ptr::null()) },
            action,
        )
    }

    pub(super) fn join_softap(ssid: &str, password: &str) -> Result<Option<String>, String> {
        let handle = open()?;
        let interfaces = interfaces(&handle)?;
        let interface = select_interface(&handle, &interfaces, ssid)
            .ok_or_else(|| "Windows 未找到 WiFi 接口".to_string())?;
        let profile_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
        let mut profile = windows_wifi_profile(&profile_name, ssid, password);
        let profile_wide = Zeroizing::new(wide(&profile));
        profile.zeroize();
        connect(
            &handle,
            &interface,
            wlan_connection_mode_temporary_profile,
            profile_wide.as_slice(),
            "加入 Windows 设备热点",
        )?;
        Ok(Some(interface_key(&interface)))
    }

    pub(super) fn restore(restore: &super::RestoreNetwork) -> Result<(), String> {
        let handle = open()?;
        let interfaces = interfaces(&handle)?;
        if let Some(original) = restore.original.as_ref() {
            let (expected_interface, profile_name) = decode_profile_id(&original.restore_id)?;
            // 记录的是原连接所在接口的 GUID；适配器重装后 GUID 会变化，此时按原
            // SSID 重新选择，避免把原网络恢复到端口热点所用的虚拟适配器上。
            let interface = interfaces
                .iter()
                .find(|interface| interface_key(interface) == expected_interface)
                .copied()
                .or_else(|| select_interface(&handle, &interfaces, &original.ssid))
                .ok_or_else(|| "Windows 原 WiFi 接口已经不可用".to_string())?;
            let profile_name = wide(profile_name);
            return connect(
                &handle,
                &interface,
                wlan_connection_mode_profile,
                &profile_name,
                "恢复 Windows 原 WiFi 网络",
            );
        }
        let Some(expected_interface) = restore.temporary_profile_id.as_deref() else {
            return Ok(());
        };
        let interface = interfaces
            .iter()
            .find(|interface| interface_key(interface) == expected_interface)
            .ok_or_else(|| "Windows 设备热点接口已经不可用".to_string())?;
        result_code(
            unsafe { WlanDisconnect(handle.0, &interface.InterfaceGuid, ptr::null()) },
            "断开 Windows 设备热点",
        )
    }
}

#[cfg(target_os = "windows")]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    windows_wlan::current_network()
}

#[cfg(target_os = "windows")]
fn platform_join_softap(ssid: &str, password: &str) -> Result<Option<String>, String> {
    windows_wlan::join_softap(ssid, password)
}

#[cfg(target_os = "windows")]
fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    windows_wlan::restore(restore)
}

#[cfg(target_os = "windows")]
fn platform_forget_softap(_restore: &RestoreNetwork) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    // Windows uses WLAN's in-memory temporary-profile mode, so no credential
    // profile can survive an abnormal process exit.
    Ok(())
}

#[cfg(target_os = "windows")]
fn windows_wifi_profile(profile_name: &str, ssid: &str, password: &str) -> Zeroizing<String> {
    let escaped_password = Zeroizing::new(xml_escape(password));
    Zeroizing::new(format!(
        "<?xml version=\"1.0\"?><WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\"><name>{}</name><SSIDConfig><SSID><name>{}</name></SSID><nonBroadcast>false</nonBroadcast></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey></security></MSM></WLANProfile>",
        xml_escape(profile_name),
        xml_escape(ssid),
        escaped_password.as_str(),
    ))
}

#[cfg(target_os = "windows")]
fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(target_os = "linux")]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    crate::network_manager::current_wifi().map(|network| {
        network.map(|network| NetworkSnapshot {
            ssid: network.ssid,
            restore_id: network.profile_path,
        })
    })
}

#[cfg(target_os = "linux")]
fn platform_join_softap(ssid: &str, password: &str) -> Result<Option<String>, String> {
    let connection_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
    crate::network_manager::join_softap(ssid, password, &connection_name).map(Some)
}

#[cfg(target_os = "linux")]
fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    if let Some(original) = restore.original.as_ref() {
        crate::network_manager::activate_profile(&original.restore_id)
    } else if let Some(profile_id) = restore.temporary_profile_id.as_ref() {
        crate::network_manager::deactivate_profile(profile_id)
    } else {
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let Some(profile_id) = restore.temporary_profile_id.as_ref() else {
        return Ok(());
    };
    crate::network_manager::delete_profile(profile_id)
}

#[cfg(target_os = "linux")]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    crate::network_manager::cleanup_profiles("TSYD SmartLink SoftAP ")
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    Err("当前平台暂不支持读取 WiFi 恢复信息".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_join_softap(_ssid: &str, _password: &str) -> Result<Option<String>, String> {
    Err("当前平台暂不支持自动加入设备热点".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_restore_network(_restore: &RestoreNetwork) -> Result<(), String> {
    Err("当前平台暂不支持恢复 WiFi 网络".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_forget_softap(_restore: &RestoreNetwork) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_adapter_selection_prefers_the_visible_target_over_enumeration_order() {
        let descriptions = vec![
            "Microsoft Wi-Fi Direct Virtual Adapter".to_string(),
            "Intel(R) Wi-Fi 6 AX200 160MHz".to_string(),
        ];

        // 枚举顺序把虚拟适配器放在前面：只按顺序取第一个就会选错接口。
        assert_eq!(
            select_wlan_interface(&descriptions, &[vec![], vec![]], "TS-3003E12345678-SETUP"),
            Some(1)
        );
        // 能扫描到目标热点是比描述文本更强的依据，即使它排在后面。
        assert_eq!(
            select_wlan_interface(
                &descriptions,
                &[vec![], vec!["TS-3003E12345678-SETUP".to_string()]],
                "TS-3003E12345678-SETUP"
            ),
            Some(1)
        );
    }

    #[test]
    fn windows_adapter_selection_skips_a_virtual_adapter_that_lists_the_target() {
        let descriptions = vec![
            "Microsoft Wi-Fi Direct Virtual Adapter".to_string(),
            "Intel(R) Wi-Fi 6 AX200 160MHz".to_string(),
        ];

        assert_eq!(
            select_wlan_interface(
                &descriptions,
                &[
                    vec!["Office WiFi".to_string()],
                    vec!["Office WiFi".to_string()]
                ],
                "Office WiFi"
            ),
            Some(0)
        );
        assert_eq!(
            select_wlan_interface(&descriptions, &[vec![], vec![]], "Other"),
            Some(1)
        );
        assert_eq!(select_wlan_interface(&[], &[], "Other"), None);
    }

    #[test]
    fn virtual_adapter_detection_is_case_insensitive() {
        assert!(looks_virtual_wlan_adapter(
            "Microsoft Wi-Fi Direct Virtual Adapter"
        ));
        assert!(looks_virtual_wlan_adapter(
            "Microsoft Hosted Network Virtual Adapter"
        ));
        assert!(!looks_virtual_wlan_adapter("Intel(R) Wi-Fi 6 AX200 160MHz"));
    }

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
