use std::{
    io::Write,
    process::{Command, Output, Stdio},
    sync::{
        Mutex as StdMutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

use crate::host_wifi;

const PRODUCT_SSID_PREFIX: &str = "TS-3003E";
const PRODUCT_SSID_SUFFIX_LEN: usize = 8;
const SOFTAP_HOST: &str = "192.168.240.1";
const DESKTOP_TCP_PORT: u16 = 18080;
const NETWORK_CHANGE_TIMEOUT: Duration = Duration::from_secs(20);
const NETWORK_POLL_INTERVAL: Duration = Duration::from_millis(500);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SoftApNetworkDto {
    pub ssid: String,
    pub rssi: i32,
    pub ambiguous: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct SoftApJoinRequest {
    pub ssid: String,
    pub pairing_pin: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiProvisionEndpointDto {
    pub host: String,
    pub port: u16,
    pub ssid: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct NetworkSnapshot {
    ssid: String,
    restore_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RestoreNetwork {
    original: Option<NetworkSnapshot>,
    softap_ssid: String,
    temporary_profile_id: Option<String>,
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

#[tauri::command]
#[allow(dead_code)]
pub async fn wifi_softap_scan(
    app: AppHandle,
    state: State<'_, WifiProvisioningState>,
) -> Result<Vec<SoftApNetworkDto>, String> {
    cleanup_stale_profiles_once(&state).await?;
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "另一个 WiFi 切换操作正在执行".to_string())?;
    host_wifi::ensure_wifi_info_access(&app).await?;
    tokio::task::spawn_blocking(platform_scan_softaps)
        .await
        .map_err(|_| "设备热点扫描任务异常结束".to_string())?
}

#[tauri::command]
#[allow(dead_code)]
pub async fn wifi_softap_join(
    app: AppHandle,
    state: State<'_, WifiProvisioningState>,
    request: SoftApJoinRequest,
) -> Result<WifiProvisionEndpointDto, String> {
    let ssid = validate_softap_ssid(&request.ssid)?;
    let pairing_pin = validate_pairing_pin(&request.pairing_pin)?;
    let password = Zeroizing::new(format!("TSYD{pairing_pin}"));
    join_softap_with_password(&app, &state, ssid, password, true).await
}

pub(crate) async fn join_softap_with_password(
    app: &AppHandle,
    state: &WifiProvisioningState,
    ssid: String,
    password: Zeroizing<String>,
    confirm_with_legacy_scan: bool,
) -> Result<WifiProvisionEndpointDto, String> {
    cleanup_stale_profiles_once(state).await?;
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "另一个 WiFi 切换操作正在执行".to_string())?;
    let generation = state.begin();

    host_wifi::ensure_wifi_info_access(app).await?;
    let reported_ssid = host_wifi::current_wifi_ssid_optional(app).await?;
    let current = current_network_snapshot().await?;
    if reported_ssid.as_deref() != current.as_ref().map(|network| network.ssid.as_str()) {
        return Err("无法可靠保存当前 WiFi 的系统恢复信息，未切换设备热点".to_string());
    }
    if current
        .as_ref()
        .is_some_and(|network| network.ssid != ssid && network.restore_id.is_empty())
    {
        return Err("当前 WiFi 没有可恢复的系统配置，未切换设备热点".to_string());
    }
    ensure_current(state, generation)?;

    if confirm_with_legacy_scan {
        let scanned = tokio::task::spawn_blocking(platform_scan_softaps)
            .await
            .map_err(|_| "设备热点确认扫描任务异常结束".to_string())??;
        ensure_softap_not_ambiguous(&scanned, &ssid)?;
    }
    ensure_current(state, generation)?;

    if let Some(restore) = state.restore_network()? {
        if restore.softap_ssid == ssid
            && current.as_ref().is_some_and(|network| network.ssid == ssid)
        {
            return Ok(softap_endpoint(ssid));
        }
        return Err("请先断开当前设备热点并恢复原网络".to_string());
    }

    if current.as_ref().is_some_and(|network| network.ssid == ssid) {
        state.set_restore_network(Some(RestoreNetwork {
            original: None,
            softap_ssid: ssid.clone(),
            temporary_profile_id: None,
        }))?;
        return Ok(softap_endpoint(ssid));
    }

    let restore = RestoreNetwork {
        original: current,
        softap_ssid: ssid.clone(),
        temporary_profile_id: None,
    };
    state.set_restore_network(Some(restore.clone()))?;
    ensure_current(state, generation)?;

    let join_ssid = ssid.clone();
    let join_password = password.clone();
    let join_result =
        tokio::task::spawn_blocking(move || platform_join_softap(&join_ssid, &join_password))
            .await
            .map_err(|_| "加入设备热点的任务异常结束".to_string())
            .and_then(|result| result);

    let temporary_profile_id = match join_result {
        Ok(profile_id) => profile_id,
        Err(error) => {
            return Err(restore_after_failure(state, &restore, error).await);
        }
    };
    state.set_temporary_profile(temporary_profile_id)?;

    if let Err(error) = ensure_current(state, generation) {
        let restore = state.restore_network()?.unwrap_or(restore);
        return Err(restore_after_failure(state, &restore, error).await);
    }
    if let Err(error) = wait_for_network(Some(&ssid), Some((state, generation))).await {
        let restore = state.restore_network()?.unwrap_or(restore);
        return Err(restore_after_failure(state, &restore, error).await);
    }
    if let Err(error) = ensure_current(state, generation) {
        let restore = state.restore_network()?.unwrap_or(restore);
        return Err(restore_after_failure(state, &restore, error).await);
    }

    Ok(softap_endpoint(ssid))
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
    let _operation = state.operation.lock().await;
    restore_saved_network(state).await
}

#[tauri::command]
#[allow(dead_code)]
pub async fn wifi_provision_cancel(state: State<'_, WifiProvisioningState>) -> Result<(), String> {
    state.cancel();
    let _operation = state.operation.lock().await;
    restore_saved_network(&state).await
}

#[tauri::command]
#[allow(dead_code)]
pub async fn wifi_provision_restore(state: State<'_, WifiProvisioningState>) -> Result<(), String> {
    state.cancel();
    let _operation = state.operation.lock().await;
    restore_saved_network(&state).await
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

fn softap_endpoint(ssid: String) -> WifiProvisionEndpointDto {
    WifiProvisionEndpointDto {
        host: SOFTAP_HOST.to_string(),
        port: DESKTOP_TCP_PORT,
        ssid,
    }
}

async fn current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    tokio::task::spawn_blocking(platform_current_network_snapshot)
        .await
        .map_err(|_| "读取当前 WiFi 恢复信息的任务异常结束".to_string())?
}

async fn wait_for_network(
    expected_ssid: Option<&str>,
    cancellation: Option<(&WifiProvisioningState, u64)>,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + NETWORK_CHANGE_TIMEOUT;
    loop {
        if let Some((state, generation)) = cancellation {
            ensure_current(state, generation)?;
        }
        let current = current_network_snapshot().await?;
        let matches = match expected_ssid {
            Some(expected) => current
                .as_ref()
                .is_some_and(|network| network.ssid == expected),
            None => current.is_none(),
        };
        if matches {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(match expected_ssid {
                Some(expected) => format!("电脑未能切换到 WiFi 网络“{expected}”"),
                None => "电脑未能断开设备热点".to_string(),
            });
        }
        tokio::time::sleep(NETWORK_POLL_INTERVAL).await;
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
    let restore_for_platform = restore.clone();
    tokio::task::spawn_blocking(move || platform_restore_network(&restore_for_platform))
        .await
        .map_err(|_| "恢复原 WiFi 网络的任务异常结束".to_string())??;
    wait_for_network(
        restore
            .original
            .as_ref()
            .map(|network| network.ssid.as_str()),
        None,
    )
    .await?;
    let restore_for_cleanup = restore.clone();
    tokio::task::spawn_blocking(move || platform_forget_softap(&restore_for_cleanup))
        .await
        .map_err(|_| "清理设备热点配置的任务异常结束".to_string())?
}

fn validate_softap_ssid(value: &str) -> Result<String, String> {
    let value = value.trim();
    let valid = value == PRODUCT_SSID_PREFIX
        || value
            .strip_prefix(PRODUCT_SSID_PREFIX)
            .is_some_and(|suffix| {
                suffix.len() == PRODUCT_SSID_SUFFIX_LEN
                    && suffix.bytes().all(|byte| byte.is_ascii_digit())
            });
    valid
        .then(|| value.to_string())
        .ok_or_else(|| "设备热点名称必须是 TS-3003E，或 TS-3003E 加 8 位数字".to_string())
}

#[allow(dead_code)]
fn validate_pairing_pin(value: &str) -> Result<&str, String> {
    (value.len() == 6 && value.bytes().all(|byte| byte.is_ascii_digit()))
        .then_some(value)
        .ok_or_else(|| "设备配对码必须是 6 位数字".to_string())
}

fn is_product_softap_ssid(ssid: &str) -> bool {
    validate_softap_ssid(ssid).is_ok()
}

fn ensure_softap_not_ambiguous(networks: &[SoftApNetworkDto], ssid: &str) -> Result<(), String> {
    networks
        .iter()
        .all(|network| network.ssid != ssid || !network.ambiguous)
        .then_some(())
        .ok_or_else(|| "检测到多个同名设备热点；请只保留一台目标设备处于热点模式".to_string())
}

fn normalize_softaps(
    networks: impl IntoIterator<Item = SoftApNetworkDto>,
) -> Vec<SoftApNetworkDto> {
    let mut networks = networks
        .into_iter()
        .filter(|network| is_product_softap_ssid(&network.ssid))
        .collect::<Vec<_>>();
    networks.sort_by(|left, right| {
        left.ssid
            .cmp(&right.ssid)
            .then_with(|| right.rssi.cmp(&left.rssi))
    });
    let mut normalized: Vec<SoftApNetworkDto> = Vec::with_capacity(networks.len());
    for network in networks {
        if let Some(existing) = normalized
            .last_mut()
            .filter(|existing| existing.ssid == network.ssid)
        {
            existing.ambiguous = true;
            existing.rssi = existing.rssi.max(network.rssi);
        } else {
            normalized.push(network);
        }
    }
    let mut networks = normalized;
    networks.sort_by(|left, right| {
        right
            .rssi
            .cmp(&left.rssi)
            .then_with(|| left.ssid.cmp(&right.ssid))
    });
    networks
}

fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command_output_with_input(command, None, action)
}

fn command_output_with_input(
    command: &mut Command,
    input: Option<&[u8]>,
    action: &str,
) -> Result<Output, String> {
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("{action}失败：{error}"))?;
    if let Some(input) = input {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| format!("{action}无法写入安全输入"))?;
        stdin
            .write_all(input)
            .map_err(|error| format!("{action}无法写入安全输入：{error}"))?;
    }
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
    output
        .status
        .success()
        .then_some(output)
        .ok_or_else(|| format!("{action}失败"))
}

#[cfg(target_os = "linux")]
fn stdout_text(output: Output, action: &str) -> Result<String, String> {
    String::from_utf8(require_command_success(output, action)?.stdout)
        .map(|value| value.trim().to_string())
        .map_err(|_| format!("{action}返回了无效文本"))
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
fn platform_scan_softaps() -> Result<Vec<SoftApNetworkDto>, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let networks = unsafe { interface.scanForNetworksWithSSID_error(None) }
        .map_err(|error| format!("macOS WiFi 扫描失败：{error}"))?;
    Ok(normalize_softaps(networks.iter().filter_map(|network| {
        Some(SoftApNetworkDto {
            ssid: unsafe { network.ssid() }?.to_string(),
            rssi: unsafe { network.rssiValue() } as i32,
            ambiguous: false,
        })
    })))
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

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    let interface =
        unsafe { client.interface() }.ok_or_else(|| "macOS 未找到 WiFi 网络接口".to_string())?;
    let Some(original) = restore.original.as_ref() else {
        unsafe { interface.disassociate() };
        return Ok(());
    };
    require_command_success(
        command_output(
            Command::new("/usr/sbin/networksetup").args([
                "-setairportnetwork",
                &original.restore_id,
                &original.ssid,
            ]),
            &format!("恢复原 WiFi 网络“{}”", original.ssid),
        )?,
        &format!("恢复原 WiFi 网络“{}”", original.ssid),
    )
    .map(|_| ())
}

#[cfg(target_os = "macos")]
fn platform_forget_softap(_restore: &RestoreNetwork) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "windows")]
mod windows_wlan {
    use std::{ffi::c_void, mem, ptr, slice};

    use windows_sys::Win32::{
        Foundation::HANDLE,
        NetworkManagement::WiFi::{
            WLAN_API_VERSION_2_0, WLAN_AVAILABLE_NETWORK_LIST, WLAN_CONNECTION_ATTRIBUTES,
            WLAN_CONNECTION_PARAMETERS, WLAN_INTERFACE_INFO, WLAN_INTERFACE_INFO_LIST,
            WlanCloseHandle, WlanConnect, WlanDisconnect, WlanEnumInterfaces, WlanFreeMemory,
            WlanGetAvailableNetworkList, WlanOpenHandle, WlanQueryInterface, WlanScan,
            dot11_BSS_type_any, wlan_connection_mode_profile,
            wlan_connection_mode_temporary_profile, wlan_interface_state_connected,
            wlan_intf_opcode_current_connection,
        },
    };
    use zeroize::{Zeroize, Zeroizing};

    use super::{NetworkSnapshot, SoftApNetworkDto, normalize_softaps, windows_wifi_profile};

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

    fn interface_id(interface: &WLAN_INTERFACE_INFO) -> String {
        utf16(&interface.strInterfaceDescription)
    }

    fn encode_profile_id(interface: &WLAN_INTERFACE_INFO, profile_name: &str) -> String {
        format!(
            "{}{PROFILE_ID_SEPARATOR}{profile_name}",
            interface_id(interface)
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
            let restore_id = (!profile_name.is_empty())
                .then(|| encode_profile_id(&interface, &profile_name))
                .unwrap_or_default();
            drop(memory);
            return Ok(Some(NetworkSnapshot { ssid, restore_id }));
        }
        Ok(None)
    }

    pub(super) fn scan() -> Result<Vec<SoftApNetworkDto>, String> {
        let handle = open()?;
        let interfaces = interfaces(&handle)?;
        if interfaces.is_empty() {
            return Err("Windows 未找到 WiFi 网络接口".to_string());
        }
        let mut scan_started = 0usize;
        let mut last_scan_error = None;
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
            if code == ERROR_SUCCESS {
                scan_started += 1;
            } else {
                last_scan_error = Some(code);
            }
        }
        if scan_started == 0 {
            return Err(format!(
                "启动 Windows WiFi 扫描失败（Windows 错误 {}）",
                last_scan_error.unwrap_or_default()
            ));
        }
        std::thread::sleep(std::time::Duration::from_millis(1500));

        let mut networks = Vec::new();
        let mut list_success = 0usize;
        let mut last_list_error = None;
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
            if code != ERROR_SUCCESS {
                last_list_error = Some(code);
                continue;
            }
            list_success += 1;
            let memory = WlanMemory(list.cast());
            let list = unsafe { &*list };
            for network in unsafe {
                slice::from_raw_parts(list.Network.as_ptr(), list.dwNumberOfItems as usize)
            } {
                if let Some(ssid) = ssid(&network.dot11Ssid) {
                    networks.push(SoftApNetworkDto {
                        ssid,
                        rssi: (network.wlanSignalQuality.min(100) as i32 / 2) - 100,
                        ambiguous: network.uNumberOfBssids > 1,
                    });
                }
            }
            drop(memory);
        }
        if list_success == 0 {
            return Err(format!(
                "读取 Windows WiFi 扫描结果失败（Windows 错误 {}）",
                last_list_error.unwrap_or_default()
            ));
        }
        Ok(normalize_softaps(networks))
    }

    fn interface_has_ssid(
        handle: &Handle,
        interface: &WLAN_INTERFACE_INFO,
        expected_ssid: &str,
    ) -> Result<bool, String> {
        let mut list = ptr::null_mut::<WLAN_AVAILABLE_NETWORK_LIST>();
        result_code(
            unsafe {
                WlanGetAvailableNetworkList(
                    handle.0,
                    &interface.InterfaceGuid,
                    0,
                    ptr::null(),
                    &mut list,
                )
            },
            "读取 Windows WiFi 网络",
        )?;
        let memory = WlanMemory(list.cast());
        let list = unsafe { &*list };
        let found =
            unsafe { slice::from_raw_parts(list.Network.as_ptr(), list.dwNumberOfItems as usize) }
                .iter()
                .any(|network| ssid(&network.dot11Ssid).as_deref() == Some(expected_ssid));
        drop(memory);
        Ok(found)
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
            dot11BssType: dot11_BSS_type_any,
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
        let mut interface = None;
        let mut successful_queries = 0usize;
        let mut last_error = None;
        for candidate in &interfaces {
            match interface_has_ssid(&handle, candidate, ssid) {
                Ok(true) => {
                    interface = Some(candidate);
                    break;
                }
                Ok(false) => successful_queries += 1,
                Err(error) => last_error = Some(error),
            }
        }
        let interface = match interface {
            Some(interface) => interface,
            None if successful_queries == 0 => {
                return Err(last_error
                    .unwrap_or_else(|| "Windows 未能读取任何 WiFi 接口的扫描结果".to_string()));
            }
            None => return Err(format!("没有扫描到设备热点“{ssid}”")),
        };
        let profile_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
        let mut profile = windows_wifi_profile(&profile_name, ssid, password);
        let profile_wide = Zeroizing::new(wide(&profile));
        profile.zeroize();
        connect(
            &handle,
            interface,
            wlan_connection_mode_temporary_profile,
            profile_wide.as_slice(),
            "加入 Windows 设备热点",
        )?;
        Ok(Some(interface_id(interface)))
    }

    pub(super) fn restore(restore: &super::RestoreNetwork) -> Result<(), String> {
        let handle = open()?;
        let interfaces = interfaces(&handle)?;
        if let Some(original) = restore.original.as_ref() {
            let (expected_interface, profile_name) = decode_profile_id(&original.restore_id)?;
            let interface = interfaces
                .iter()
                .find(|interface| interface_id(interface) == expected_interface)
                .ok_or_else(|| "Windows 原 WiFi 接口已经不可用".to_string())?;
            let profile_name = wide(profile_name);
            return connect(
                &handle,
                interface,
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
            .find(|interface| interface_id(interface) == expected_interface)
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
fn platform_scan_softaps() -> Result<Vec<SoftApNetworkDto>, String> {
    windows_wlan::scan()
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
        "<?xml version=\"1.0\"?><WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\"><name>{}</name><SSIDConfig><SSID><name>{}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey></security></MSM></WLANProfile>",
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
fn linux_connected_wifi_device() -> Result<Option<String>, String> {
    let devices = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-t",
                "--escape",
                "no",
                "-f",
                "DEVICE,TYPE,STATE",
                "device",
                "status",
            ]),
            "读取 Linux WiFi 接口",
        )?,
        "读取 Linux WiFi 接口",
    )?;
    Ok(devices.lines().find_map(|line| {
        let mut fields = line.rsplitn(3, ':');
        let state = fields.next()?;
        let kind = fields.next()?;
        let device = fields.next()?;
        (kind == "wifi" && state == "connected").then(|| device.to_string())
    }))
}

#[cfg(target_os = "linux")]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    let ssid = ssid::get_ssid().filter(|value| !value.trim().is_empty());
    let Some(ssid) = ssid else {
        return Ok(None);
    };
    let device = linux_connected_wifi_device()?
        .ok_or_else(|| "Linux 未找到已连接的 WiFi 接口".to_string())?;
    let restore_id = stdout_text(
        command_output(
            Command::new("nmcli").args(["-g", "GENERAL.CON-UUID", "device", "show", &device]),
            "读取 Linux WiFi 系统配置",
        )?,
        "读取 Linux WiFi 系统配置",
    )?;
    if restore_id.is_empty() || restore_id == "--" {
        return Err("Linux 当前 WiFi 没有可恢复的系统配置".to_string());
    }
    Ok(Some(NetworkSnapshot { ssid, restore_id }))
}

#[cfg(target_os = "linux")]
fn platform_scan_softaps() -> Result<Vec<SoftApNetworkDto>, String> {
    let text = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-t",
                "--escape",
                "yes",
                "-f",
                "SSID,SIGNAL",
                "device",
                "wifi",
                "list",
                "--rescan",
                "yes",
            ]),
            "扫描 Linux WiFi 网络",
        )?,
        "扫描 Linux WiFi 网络",
    )?;
    Ok(normalize_softaps(text.lines().filter_map(|line| {
        let (ssid, signal) = line.rsplit_once(':')?;
        Some(SoftApNetworkDto {
            ssid: ssid.replace("\\:", ":").replace("\\\\", "\\"),
            rssi: signal.parse::<i32>().ok()? / 2 - 100,
            ambiguous: false,
        })
    })))
}

#[cfg(target_os = "linux")]
fn platform_join_softap(ssid: &str, password: &str) -> Result<Option<String>, String> {
    let connection_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
    let mut password_input = Zeroizing::new(password.as_bytes().to_vec());
    password_input.push(b'\n');
    let connect = require_command_success(
        command_output_with_input(
            Command::new("nmcli").args([
                "--ask",
                "device",
                "wifi",
                "connect",
                ssid,
                "name",
                &connection_name,
                "private",
                "yes",
            ]),
            Some(&password_input),
            "加入 Linux 设备热点",
        )?,
        "加入 Linux 设备热点",
    );
    if let Err(error) = connect {
        let _ = command_output(
            Command::new("nmcli").args(["connection", "delete", "id", &connection_name]),
            "清理 Linux 设备热点配置",
        );
        return Err(error);
    }
    let connection_id = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-g",
                "connection.uuid",
                "connection",
                "show",
                &connection_name,
            ]),
            "读取 Linux 设备热点配置",
        )?,
        "读取 Linux 设备热点配置",
    )?;
    if connection_id.is_empty() {
        let _ = command_output(
            Command::new("nmcli").args(["connection", "delete", "id", &connection_name]),
            "清理 Linux 设备热点配置",
        );
        return Err("Linux 设备热点配置没有 UUID".to_string());
    }
    Ok(Some(connection_id))
}

#[cfg(target_os = "linux")]
fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    let output = if let Some(original) = restore.original.as_ref() {
        command_output(
            Command::new("nmcli").args(["connection", "up", "uuid", &original.restore_id]),
            "恢复 Linux 原 WiFi 网络",
        )?
    } else if let Some(profile_id) = restore.temporary_profile_id.as_ref() {
        command_output(
            Command::new("nmcli").args(["connection", "down", "uuid", profile_id]),
            "断开 Linux 设备热点",
        )?
    } else if let Some(device) = linux_connected_wifi_device()? {
        command_output(
            Command::new("nmcli").args(["device", "disconnect", &device]),
            "断开 Linux 设备热点",
        )?
    } else {
        return Ok(());
    };
    require_command_success(output, "恢复 Linux 原 WiFi 网络").map(|_| ())
}

#[cfg(target_os = "linux")]
fn platform_forget_softap(restore: &RestoreNetwork) -> Result<(), String> {
    let Some(profile_id) = restore.temporary_profile_id.as_ref() else {
        return Ok(());
    };
    require_command_success(
        command_output(
            Command::new("nmcli").args(["connection", "delete", "uuid", profile_id]),
            "清理 Linux 设备热点配置",
        )?,
        "清理 Linux 设备热点配置",
    )
    .map(|_| ())
}

#[cfg(target_os = "linux")]
fn platform_cleanup_stale_profiles() -> Result<(), String> {
    const PROFILE_PREFIX: &str = "TSYD SmartLink SoftAP ";

    let profiles = stdout_text(
        command_output(
            Command::new("nmcli").args([
                "-t",
                "--escape",
                "no",
                "-f",
                "UUID,NAME",
                "connection",
                "show",
            ]),
            "读取 Linux WiFi 配置",
        )?,
        "读取 Linux WiFi 配置",
    )?;
    for line in profiles.lines() {
        let Some((profile_id, profile_name)) = line.split_once(':') else {
            continue;
        };
        if !profile_name.starts_with(PROFILE_PREFIX) {
            continue;
        }
        require_command_success(
            command_output(
                Command::new("nmcli").args(["connection", "delete", "uuid", profile_id]),
                "清理过期 Linux 设备热点配置",
            )?,
            "清理过期 Linux 设备热点配置",
        )?;
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_current_network_snapshot() -> Result<Option<NetworkSnapshot>, String> {
    Err("当前平台暂不支持读取 WiFi 恢复信息".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_scan_softaps() -> Result<Vec<SoftApNetworkDto>, String> {
    Err("当前平台暂不支持扫描设备热点".to_string())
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
    fn validates_exact_product_softap_and_derives_fixed_endpoint() {
        assert_eq!(validate_softap_ssid("TS-3003E").unwrap(), "TS-3003E");
        assert_eq!(
            validate_softap_ssid(" TS-3003E00000001 ").unwrap(),
            "TS-3003E00000001"
        );
        for invalid in [
            "ts-3003e00000001",
            "TS-3003E0000000A",
            "TS-3003E000000001",
            "TS-3003E0000-001",
            "TSYD-2939-DIAG",
        ] {
            assert!(validate_softap_ssid(invalid).is_err(), "{invalid}");
        }
        assert!(validate_pairing_pin("123456").is_ok());
        assert!(validate_pairing_pin("12345A").is_err());

        let endpoint = softap_endpoint("TS-3003E00000001".to_string());
        assert_eq!(endpoint.host, SOFTAP_HOST);
        assert_eq!(endpoint.port, DESKTOP_TCP_PORT);
        assert_eq!(endpoint.ssid, "TS-3003E00000001");
    }

    #[test]
    fn normalizes_scanned_product_hotspots() {
        let result = normalize_softaps([
            SoftApNetworkDto {
                ssid: "Office".to_string(),
                rssi: -20,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E00000001".to_string(),
                rssi: -70,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E00000001".to_string(),
                rssi: -45,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E00000002".to_string(),
                rssi: -60,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E0000000A".to_string(),
                rssi: -10,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E".to_string(),
                rssi: -65,
                ambiguous: false,
            },
            SoftApNetworkDto {
                ssid: "TS-3003E".to_string(),
                rssi: -50,
                ambiguous: false,
            },
        ]);
        assert_eq!(
            result,
            [
                SoftApNetworkDto {
                    ssid: "TS-3003E00000001".to_string(),
                    rssi: -45,
                    ambiguous: true,
                },
                SoftApNetworkDto {
                    ssid: "TS-3003E".to_string(),
                    rssi: -50,
                    ambiguous: true,
                },
                SoftApNetworkDto {
                    ssid: "TS-3003E00000002".to_string(),
                    rssi: -60,
                    ambiguous: false,
                },
            ]
        );
        assert!(ensure_softap_not_ambiguous(&result, "TS-3003E00000002").is_ok());
        assert!(ensure_softap_not_ambiguous(&result, "TS-3003E").is_err());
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
