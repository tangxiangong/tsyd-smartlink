use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use btleplug::api::{
    Central, CentralEvent, CharPropFlags, Characteristic, Manager as _, Peripheral as _,
    ScanFilter, WriteType,
};
use btleplug::platform::{Adapter, Manager, Peripheral, PeripheralId};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::{Mutex, broadcast};
use tokio::time::{Instant, sleep, timeout};
use uuid::Uuid;

use crate::cpr_protocol::{
    AlarmLifecycle, BatteryPayload, CPR_PROFILE_ID, CprFrame, CprMode, DeviceRunState, FrameType,
    HelloAckPayload, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, InjectionLogDetail,
    InjectionLogDetailDto, LogDayPayload, LogEventPayload, LogLevel, LogModuleUsagePayload,
    LogStoragePayload, SUPPORTED_LOG_EVENT_CODES, SessionCloseReason, StatusPayload,
    StoredLogPayload, StreamSamplePayload, TargetsPayload, UsageTimeDetails, UsageTimePage,
};
use crate::device_protocol::{
    DeviceFrame, DeviceFrameEvent, DeviceFrameStreamDecoder, MIN_FRAME_LEN,
};
use crate::host_wifi;
use crate::trusted_devices::TrustedDeviceRecord;
use crate::wifi_onboarding::{
    WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
    device_wifi_provision_error, valid_device_ipv4,
};

const SCAN_DURATION: Duration = Duration::from_secs(2);
const LINK_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const LINK_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const LINK_DISCONNECT_SETTLE_DELAY: Duration = Duration::from_millis(300);
const LINK_DISCONNECT_POLL_INTERVAL: Duration = Duration::from_millis(50);
const SERVICE_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(8);
const NOTIFICATION_SETUP_TIMEOUT: Duration = Duration::from_secs(8);
/// 静默时只按这个周期向 CoreBluetooth 查询物理连接状态；静默本身不是断链证据。
/// 周期仍覆盖一次日志查询重试窗口，避免查询尚未完成就产生无意义的健康探测。
const DEVICE_FRAME_HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(12);
const ONBOARDING_NOTIFICATION_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(1);
const RESPONSE_RETRIES: usize = 2;
/// 日志查询要走 Task_Log 委托并访问日志存储，固件自己按 `WDG_LOG_QUERY_GRACE_MS`
/// （3 s）放宽看门狗，因此这类请求不能用 1 s 的通用超时，否则设备还在正常应答就被判失败。
const LOG_QUERY_TIMEOUT: Duration = Duration::from_secs(4);
/// 固件在预算内答得出就答得出，重试只用来兜掉丢包，不必叠满通用重试次数。
const LOG_QUERY_RETRIES: usize = 1;
const RESPONSE_CHANNEL_CAPACITY: usize = 32;
const PAIRING_PIN_LEN: usize = 6;
const WIFI_OPERATION_TIMEOUT: Duration = Duration::from_secs(35);
const WIFI_SSID_MAX_LEN: usize = 20;
const WIFI_PASSWORD_MAX_LEN: usize = 32;
const BLE_TRANSPARENT_WRITE_MAX_LEN: usize = 20;
const WIFI_CREDENTIAL_CHUNK_LEN: usize = BLE_TRANSPARENT_WRITE_MAX_LEN - MIN_FRAME_LEN - 1;
const HISTORY_LOG_LIMIT_MAX: usize = 200;
const HISTORY_SCAN_BATCH_MAX: u32 = 50;

const DEVICE_NAME_PREFIXES: [&str; 3] = ["通盛易达-", "TSYD-", "TS-"];
const TRANSPARENT_SERVICE_UUID: &str = "55535343-fe7d-4ae5-8fa9-9fafd205e455";
const TRANSPARENT_TX_UUID: &str = "49535343-8841-43f4-a8d4-ecbe34729bb3";
const TRANSPARENT_RX_UUID: &str = "49535343-1e4d-4bd9-ba61-23c647249616";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleDeviceDto {
    pub peripheral_id: String,
    pub advertised_name: String,
    pub alias: Option<String>,
    pub rssi: Option<i16>,
    pub last_connected: bool,
    pub trusted: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectRequest {
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub last_connected_at: String,
    #[serde(default)]
    pub pairing_pin: Option<String>,
    /// Whether this connection may read or write the Bluetooth trusted-device
    /// store. A one-time connection supplies its PIN but leaves this false.
    #[serde(default)]
    pub remember_trust: bool,
    /// Whether this is a full telemetry session. WiFi onboarding uses a
    /// short-lived control link with a tighter notification idle timeout.
    #[serde(default = "true_default")]
    pub telemetry_session: bool,
}

fn true_default() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleConnectedDto {
    pub peripheral_id: String,
    pub alias: String,
    pub advertised_name: String,
    pub protocol_version: String,
    pub profile_id: u16,
    pub firmware: String,
    pub product_number: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BleWifiNetworkDto {
    pub ssid: String,
    pub rssi: i8,
    pub channel: u8,
    pub security: u8,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BleWifiProvisionResultDto {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BleWifiProvisionError {
    HostCredentials(String),
    DeviceReported(u16),
    TimedOut,
    Transport(String),
}

impl BleWifiProvisionError {
    pub(crate) fn into_onboarding_error(self) -> WifiOnboardingErrorDto {
        match self {
            Self::HostCredentials(_) => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
                Some(WifiOnboardingErrorField::TargetPassword),
                true,
            ),
            Self::DeviceReported(error_code) => device_wifi_provision_error(error_code),
            Self::TimedOut => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                Some(WifiOnboardingErrorField::Timeout),
                true,
            ),
            Self::Transport(_) => {
                WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::DeviceNotReceived, None, true)
            }
        }
    }
}

impl std::fmt::Display for BleWifiProvisionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HostCredentials(message) | Self::Transport(message) => {
                formatter.write_str(message)
            }
            Self::DeviceReported(error_code) => write!(
                formatter,
                "设备连接 WiFi 失败：{}",
                wifi_provision_error_message(*error_code)
            ),
            Self::TimedOut => formatter.write_str("等待设备连接 WiFi 超时"),
        }
    }
}

impl From<String> for BleWifiProvisionError {
    fn from(message: String) -> Self {
        Self::Transport(message)
    }
}

struct DesktopBleSession {
    inner: Arc<Mutex<DesktopBleInner>>,
    lifecycle: Mutex<()>,
    responses: broadcast::Sender<DeviceFrame>,
    history_request_id: AtomicU64,
}

struct DesktopBleInner {
    manager: Option<Manager>,
    adapter: Option<Adapter>,
    peripheral: Option<Peripheral>,
    peripheral_id: Option<String>,
    notify_characteristic: Option<Characteristic>,
    rx_characteristic: Option<Characteristic>,
    rx_write_type: Option<WriteType>,
    notify_task: Option<tauri::async_runtime::JoinHandle<()>>,
    next_seq: u8,
    profile_id: u16,
    generation: u64,
    app: Option<AppHandle>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PairingPinSource {
    Provided,
    EncryptedStore,
}

#[derive(Debug, PartialEq, Eq)]
enum BleAuthenticationError {
    InvalidPin,
    Locked,
    PairingRequired,
    InvalidResponse,
    Transport(String),
}

impl BleAuthenticationError {
    fn invalidates_stored_pin(&self) -> bool {
        matches!(self, Self::InvalidPin)
    }
}

impl std::fmt::Display for BleAuthenticationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPin => formatter.write_str("蓝牙配对码错误"),
            Self::Locked => formatter.write_str("蓝牙配对失败次数过多，请 30 秒后重试"),
            Self::PairingRequired => formatter.write_str("设备要求先完成蓝牙配对认证"),
            Self::InvalidResponse => formatter.write_str("设备返回了无效的蓝牙配对结果"),
            Self::Transport(message) => formatter.write_str(message),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleConnectionStateEvent {
    state: &'static str,
    peripheral_id: Option<String>,
    message: Option<String>,
    reason: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleStatusEvent {
    session_id: String,
    state: &'static str,
    mode: &'static str,
    runtime_seconds: u32,
    battery_percent: Option<u8>,
    fault_code: u16,
    charge_state: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BleBatteryDetails {
    state_of_health_percent: Option<u8>,
    cycle_count: Option<u16>,
    remaining_capacity_mah: Option<u16>,
    full_charge_capacity_mah: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalLogDto {
    date_yyyymmdd: u32,
    record_index: u32,
    timestamp_sec: u32,
    level: &'static str,
    module: String,
    event_name: String,
    code: u16,
    arg0: u16,
    arg1: u16,
    summary: String,
    /// Profile 3 record detail page values.
    injection: Option<InjectionLogDetailDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStorageDto {
    online: bool,
    mounted: bool,
    had_write_error: bool,
    capacity_bytes: u32,
    total_records: u32,
    record_slot_size: u16,
    total_days: u16,
    /// 按日志模块分类的条数，下标 `i` 对应 `module_id = i + 1`。
    module_records: Vec<u32>,
}

fn log_storage_dto(storage: LogStoragePayload, usage: LogModuleUsagePayload) -> LogStorageDto {
    LogStorageDto {
        online: storage.online,
        mounted: storage.mounted,
        had_write_error: storage.had_write_error,
        capacity_bytes: storage.capacity_bytes,
        total_records: storage.total_records,
        record_slot_size: storage.record_slot_size,
        total_days: storage.total_days,
        module_records: usage.module_records,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleStreamSampleEvent {
    session_id: String,
    depth_mm: Option<f32>,
    rate_bpm: Option<f32>,
    tidal_volume_ml: Option<u16>,
    etco2_mmhg: Option<f32>,
    respiration_rate_bpm: Option<u16>,
    spo2_percent: Option<u8>,
    pulse_rate_bpm: Option<u16>,
    flags: u8,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleTargetsEvent {
    session_id: String,
    target_depth_mm: Option<f32>,
    target_rate_bpm: Option<f32>,
    target_tidal_volume_ml: Option<u16>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BleLogEvent {
    session_id: String,
    level: &'static str,
    module: String,
    event_name: String,
    code: u16,
    arg0: u16,
    arg1: u16,
    summary: String,
    alarm_lifecycle: AlarmLifecycle,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleSessionRequest {
    pub peripheral_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleHistoryRequest {
    pub peripheral_id: String,
    pub limit: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursorDto {
    day_index: u16,
    record_offset: u32,
    date_yyyymmdd: Option<u32>,
    snapshot_record_count: Option<u32>,
    before_date_yyyymmdd: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFiltersDto {
    start_date: String,
    end_date: String,
    level: String,
    module_id: Option<u8>,
    event_code: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleHistoryPageRequest {
    peripheral_id: String,
    request_id: u64,
    cursor: Option<HistoryCursorDto>,
    page_size: usize,
    scan_size: u32,
    #[serde(default)]
    count_only: bool,
    #[serde(default)]
    skip_records: u32,
    #[serde(default)]
    filters: HistoryFiltersDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPageDto {
    records: Vec<HistoricalLogDto>,
    next_cursor: Option<HistoryCursorDto>,
    scanned_records: u32,
    counted_records: Option<u32>,
}

fn validate_history_filters(profile_id: u16, filters: &HistoryFiltersDto) -> Result<(), String> {
    if !matches!(
        filters.level.as_str(),
        "" | "all" | "INFO" | "WARN" | "ERROR" | "DEBUG"
    ) {
        return Err("日志级别筛选值无效".to_string());
    }
    let valid_module = |module: u8| {
        if profile_id == crate::cpr_protocol::INJECTION_PROFILE_ID {
            (1..=4).contains(&module)
        } else if profile_id == INFUSION_PROFILE_ID {
            (1..=2).contains(&module)
        } else {
            (1..=7).contains(&module)
        }
    };
    if filters
        .module_id
        .is_some_and(|module| !valid_module(module))
    {
        return Err("日志模块筛选值无效".to_string());
    }
    let valid_event = |code: u16| {
        if profile_id == crate::cpr_protocol::INJECTION_PROFILE_ID {
            (1..=4).contains(&(code >> 8)) && (1..=16).contains(&(code & 255))
        } else if profile_id == INFUSION_PROFILE_ID {
            matches!(code, 0x0101..=0x0102 | 0x0105..=0x0107 | 0x0109..=0x010A | 0x0201..=0x0214)
        } else {
            SUPPORTED_LOG_EVENT_CODES.contains(&code)
        }
    };
    if filters.event_code.is_some_and(|code| !valid_event(code)) {
        return Err("日志事件筛选值无效".to_string());
    }
    if let (Some(module), Some(code)) = (filters.module_id, filters.event_code)
        && module != (code >> 8) as u8
    {
        return Err("日志模块与事件筛选不一致".to_string());
    }
    if !valid_history_date(&filters.start_date) || !valid_history_date(&filters.end_date) {
        return Err("日志日期筛选值无效".to_string());
    }
    if !filters.start_date.is_empty()
        && !filters.end_date.is_empty()
        && filters.start_date > filters.end_date
    {
        return Err("日志开始日期不能晚于结束日期".to_string());
    }
    Ok(())
}

fn valid_history_date(value: &str) -> bool {
    crate::history_date::valid(value)
}

pub struct DesktopBleState {
    scanner: DesktopBleSession,
    sessions: Mutex<HashMap<String, Arc<DesktopBleSession>>>,
}

impl Default for DesktopBleState {
    fn default() -> Self {
        Self {
            scanner: DesktopBleSession::default(),
            sessions: Mutex::new(HashMap::new()),
        }
    }
}

impl DesktopBleState {
    async fn scan(&self, app: AppHandle) -> Result<Vec<BleDeviceDto>, String> {
        self.scanner.scan(app).await
    }

    async fn connect(
        &self,
        app: AppHandle,
        request: BleConnectRequest,
    ) -> Result<BleConnectedDto, String> {
        let peripheral_id = request.peripheral_id.clone();
        let previous = self.sessions.lock().await.get(&peripheral_id).cloned();
        if let Some(previous) = previous {
            previous.disconnect().await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&peripheral_id)
                .is_some_and(|current| Arc::ptr_eq(current, &previous))
            {
                sessions.remove(&peripheral_id);
            }
        }

        let session = Arc::new(DesktopBleSession::default());
        let connected = session.connect(app, request).await?;
        self.sessions.lock().await.insert(peripheral_id, session);
        Ok(connected)
    }

    pub(crate) async fn disconnect(&self, peripheral_id: &str) -> Result<(), String> {
        let session = self.sessions.lock().await.get(peripheral_id).cloned();
        if let Some(session) = session {
            session.disconnect().await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(peripheral_id)
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                sessions.remove(peripheral_id);
            }
        }
        Ok(())
    }

    async fn write_command(
        &self,
        peripheral_id: &str,
        frame_type: FrameType,
    ) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.write_command(frame_type).await
    }

    async fn get_status(&self, peripheral_id: &str) -> Result<Option<BleStatusEvent>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.get_status(peripheral_id).await
    }

    async fn get_battery(&self, peripheral_id: &str) -> Result<BleBatteryDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.get_battery(peripheral_id).await
    }

    async fn get_usage_time(&self, peripheral_id: &str) -> Result<UsageTimeDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "设备会话不存在".to_string())?;
        session.get_usage_time().await
    }

    async fn load_history(
        &self,
        peripheral_id: &str,
        limit: usize,
    ) -> Result<Vec<HistoricalLogDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.load_history(limit).await
    }

    async fn load_history_page(
        &self,
        request: BleHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(&request.peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备未连接".to_string())?;
        session.begin_history_request(request.request_id);
        session.load_history_page(request).await
    }

    async fn load_log_storage(&self, peripheral_id: &str) -> Result<LogStorageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.load_log_storage().await
    }

    async fn wifi_scan(&self, peripheral_id: &str) -> Result<Vec<BleWifiNetworkDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.wifi_scan().await
    }

    pub(crate) async fn wifi_provision_current(
        &self,
        app: &AppHandle,
        peripheral_id: &str,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let credentials = host_wifi::current_wifi_credentials(app)
            .await
            .map_err(BleWifiProvisionError::HostCredentials)?;
        self.wifi_provision_credentials(
            peripheral_id,
            &credentials.ssid,
            credentials.password.as_str(),
        )
        .await
    }

    async fn wifi_provision_credentials(
        &self,
        peripheral_id: &str,
        ssid: &str,
        password: &str,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| BleWifiProvisionError::Transport("蓝牙设备会话不存在".to_string()))?;
        session.wifi_provision(ssid, password).await
    }
}

impl Default for DesktopBleSession {
    fn default() -> Self {
        let (responses, _) = broadcast::channel(RESPONSE_CHANNEL_CAPACITY);
        Self {
            inner: Arc::new(Mutex::new(DesktopBleInner {
                manager: None,
                adapter: None,
                peripheral: None,
                peripheral_id: None,
                notify_characteristic: None,
                rx_characteristic: None,
                rx_write_type: None,
                notify_task: None,
                next_seq: 1,
                profile_id: CPR_PROFILE_ID,
                generation: 1,
                app: None,
            })),
            lifecycle: Mutex::new(()),
            responses,
            history_request_id: AtomicU64::new(0),
        }
    }
}

impl DesktopBleSession {
    fn begin_history_request(&self, request_id: u64) {
        self.history_request_id
            .fetch_max(request_id, Ordering::AcqRel);
    }

    fn history_request_is_current(&self, request_id: u64) -> bool {
        self.history_request_id.load(Ordering::Acquire) == request_id
    }

    pub async fn scan(&self, app: AppHandle) -> Result<Vec<BleDeviceDto>, String> {
        let _operation = self.lifecycle.lock().await;
        crate::diagnostic_log::record("INFO", "ble.scan.started", serde_json::json!({}));
        self.remember_app(app.clone()).await;

        // CoreBluetooth keeps previously discovered peripherals for the lifetime of an adapter.
        // A scanner must start from a fresh adapter so an offline trusted device cannot be replayed
        // as a result of the current scan.
        let manager = Manager::new()
            .await
            .map_err(|error| format!("无法初始化蓝牙管理器：{error}"))?;
        let adapters = manager
            .adapters()
            .await
            .map_err(|error| format!("无法枚举蓝牙适配器：{error}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "未找到可用的蓝牙适配器".to_string())?;
        let mut events = adapter
            .events()
            .await
            .map_err(|error| format!("无法监听蓝牙扫描结果：{error}"))?;
        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|error| format!("无法开始蓝牙扫描：{error}"))?;

        let deadline = tokio::time::Instant::now() + SCAN_DURATION;
        let mut discovered_ids = HashSet::new();
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match timeout(remaining, events.next()).await {
                Ok(Some(event)) => {
                    if let Some(id) = scan_advertisement_id(&event) {
                        discovered_ids.insert(id.clone());
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
        let _ = adapter.stop_scan().await;

        crate::diagnostic_log::record(
            "DEBUG",
            "ble.scan.discovered",
            serde_json::json!({"count": discovered_ids.len()}),
        );

        let trusted_devices = crate::trusted_device_store(&app)?.load()?.devices;
        let last_connected_id = trusted_devices
            .iter()
            .max_by(|left, right| left.last_connected_at.cmp(&right.last_connected_at))
            .map(|record| record.peripheral_id.as_str());

        let mut devices = Vec::new();
        for peripheral_id in discovered_ids {
            let peripheral = match adapter.peripheral(&peripheral_id).await {
                Ok(peripheral) => peripheral,
                Err(_) => continue,
            };
            let properties = match peripheral.properties().await {
                Ok(Some(properties)) => properties,
                Ok(None) | Err(_) => continue,
            };

            let Some(advertised_name) = preferred_advertising_name(
                properties.advertisement_name.as_deref(),
                properties.local_name.as_deref(),
            ) else {
                continue;
            };

            let Some(configured_name) = configured_advertising_name(advertised_name) else {
                continue;
            };

            let peripheral_id = peripheral.id().to_string();
            let trusted_record = trusted_devices
                .iter()
                .find(|record| record.peripheral_id == peripheral_id);

            devices.push(BleDeviceDto {
                peripheral_id: peripheral_id.clone(),
                advertised_name: configured_name.to_string(),
                alias: trusted_record.map(|record| record.alias.clone()),
                rssi: properties.rssi,
                last_connected: last_connected_id == Some(peripheral_id.as_str()),
                trusted: trusted_record.is_some_and(|record| record.trusted),
            });
        }

        devices.sort_by(|left, right| {
            right
                .last_connected
                .cmp(&left.last_connected)
                .then_with(|| right.trusted.cmp(&left.trusted))
                .then_with(|| right.rssi.cmp(&left.rssi))
        });

        crate::diagnostic_log::record(
            "INFO",
            "ble.scan.finished",
            serde_json::json!({"devices": devices.len()}),
        );

        Ok(devices)
    }

    pub async fn connect(
        &self,
        app: AppHandle,
        request: BleConnectRequest,
    ) -> Result<BleConnectedDto, String> {
        let _operation = self.lifecycle.lock().await;
        let trusted_store = crate::trusted_device_store(&app)?;
        let trusted_devices = trusted_store.load()?.devices;
        let is_trusted = may_reuse_stored_trust(&request, &trusted_devices);
        let (pairing_pin, pairing_pin_source) = resolve_pairing_pin(&request, is_trusted).await?;
        self.disconnect_inner().await?;
        self.remember_app(app.clone()).await;

        emit_connection_state(
            &app,
            "connecting",
            Some(&request.peripheral_id),
            Some("正在连接蓝牙设备"),
        )?;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.ble.connect.started",
            &format!("peripheral_id={}", request.peripheral_id),
        );

        let adapter = self.adapter().await?;
        let peripheral = self
            .find_peripheral(&adapter, &request.peripheral_id)
            .await?;

        // 新建 CoreBluetooth manager 后仍可能取到系统缓存的旧连接。直接再次 connect
        // 会让 CoreBluetooth 或设备端保留半开会话，先完整释放再建立新链路。
        match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await {
            Ok(Ok(true)) => {
                crate::diagnostic_log::event(
                    "WARN",
                    "telemetry.ble.connect.stale_link_detected",
                    &format!("peripheral_id={}", request.peripheral_id),
                );
                disconnect_peripheral_confirmed(&peripheral).await?;
                tokio::time::sleep(LINK_DISCONNECT_SETTLE_DELAY).await;
            }
            Ok(Ok(false)) => {}
            Ok(Err(error)) => crate::diagnostic_log::event(
                "WARN",
                "telemetry.ble.connect.preflight_probe_failed",
                &format!(
                    "peripheral_id={} raw_error={error:?}",
                    request.peripheral_id
                ),
            ),
            Err(_) => crate::diagnostic_log::event(
                "WARN",
                "telemetry.ble.connect.preflight_probe_timeout",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
        }

        match timeout(LINK_CONNECT_TIMEOUT, peripheral.connect()).await {
            Ok(Ok(())) => crate::diagnostic_log::event(
                "INFO",
                "telemetry.ble.connect.link_connected",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(&request.peripheral_id, "link", &format!("{error:?}"));
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法连接蓝牙设备：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(&request.peripheral_id, "link", "timeout");
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("蓝牙链路连接超时，请确认设备蓝牙已开启".to_string());
            }
        }
        match timeout(SERVICE_DISCOVERY_TIMEOUT, peripheral.discover_services()).await {
            Ok(Ok(())) => crate::diagnostic_log::event(
                "INFO",
                "telemetry.ble.connect.services_discovered",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "service_discovery",
                    &format!("{error:?}"),
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法发现蓝牙服务：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(&request.peripheral_id, "service_discovery", "timeout");
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("蓝牙服务发现超时，请重新连接设备".to_string());
            }
        }
        let (tx_characteristic, rx_characteristic, rx_write_type) =
            match discover_transparent_characteristics(&peripheral) {
                Ok(characteristics) => characteristics,
                Err(error) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "characteristic_discovery",
                        &error,
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err(error);
                }
            };

        let mut notifications =
            match timeout(NOTIFICATION_SETUP_TIMEOUT, peripheral.notifications()).await {
                Ok(Ok(notifications)) => notifications,
                Ok(Err(error)) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "notification_stream",
                        &format!("{error:?}"),
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err(format!("无法打开蓝牙通知流：{error}"));
                }
                Err(_) => {
                    log_ble_connect_failure(
                        &request.peripheral_id,
                        "notification_stream",
                        "timeout",
                    );
                    disconnect_peripheral_bounded(&peripheral).await;
                    return Err("打开蓝牙通知流超时".to_string());
                }
            };
        match timeout(
            NOTIFICATION_SETUP_TIMEOUT,
            peripheral.subscribe(&tx_characteristic),
        )
        .await
        {
            Ok(Ok(())) => crate::diagnostic_log::event(
                "INFO",
                "telemetry.ble.connect.notification_subscribed",
                &format!("peripheral_id={}", request.peripheral_id),
            ),
            Ok(Err(error)) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "notification_subscribe",
                    &format!("{error:?}"),
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err(format!("无法订阅蓝牙通知特征：{error}"));
            }
            Err(_) => {
                log_ble_connect_failure(
                    &request.peripheral_id,
                    "notification_subscribe",
                    "timeout",
                );
                disconnect_peripheral_bounded(&peripheral).await;
                return Err("订阅蓝牙通知超时，请重新连接设备".to_string());
            }
        }
        let response_sender = self.responses.clone();
        let notify_inner = self.inner.clone();
        let notify_app = app.clone();
        let notify_peripheral_id = request.peripheral_id.clone();
        let notify_peripheral = peripheral.clone();
        let notify_tx_characteristic = tx_characteristic.clone();
        let notify_rx_characteristic = rx_characteristic.clone();
        let notification_idle_timeout = if request.telemetry_session {
            DEVICE_FRAME_HEALTH_CHECK_INTERVAL
        } else {
            ONBOARDING_NOTIFICATION_IDLE_TIMEOUT
        };

        let generation = {
            let mut inner = self.inner.lock().await;
            inner.generation = next_generation(inner.generation);
            inner.peripheral = Some(peripheral.clone());
            inner.peripheral_id = Some(request.peripheral_id.clone());
            inner.notify_characteristic = Some(tx_characteristic);
            inner.rx_characteristic = Some(rx_characteristic);
            inner.rx_write_type = Some(rx_write_type);
            inner.profile_id = profile_id_for_advertised_name(&request.advertised_name);
            inner.notify_task = None;
            inner.app = Some(app.clone());
            inner.generation
        };

        let context = crate::diagnostic_log::current_context();
        let notify_task = tauri::async_runtime::spawn(crate::diagnostic_log::with_context(
            context,
            async move {
                let mut frame_decoder = DeviceFrameStreamDecoder::default();
                let mut silent_intervals = 0u32;
                let disconnect_message = loop {
                    let notification = match timeout(
                        notification_idle_timeout,
                        notifications.next(),
                    )
                    .await
                    {
                        Ok(Some(notification)) => {
                            silent_intervals = 0;
                            notification
                        }
                        Ok(None) => {
                            crate::diagnostic_log::event(
                                "WARN",
                                "telemetry.ble.notification_stream_ended",
                                &format!("peripheral_id={notify_peripheral_id}"),
                            );
                            let connected =
                                timeout(LINK_DISCONNECT_TIMEOUT, notify_peripheral.is_connected())
                                    .await;
                            if matches!(connected, Ok(Ok(false))) {
                                break "蓝牙设备已断开连接";
                            }

                            let reopened = timeout(
                                NOTIFICATION_SETUP_TIMEOUT,
                                notify_peripheral.notifications(),
                            )
                            .await;
                            match reopened {
                                Ok(Ok(next_notifications)) => {
                                    notifications = next_notifications;
                                    frame_decoder = DeviceFrameStreamDecoder::default();
                                    crate::diagnostic_log::event(
                                        "INFO",
                                        "telemetry.ble.notification_stream_reopened",
                                        &format!("peripheral_id={notify_peripheral_id}"),
                                    );
                                    match timeout(
                                        NOTIFICATION_SETUP_TIMEOUT,
                                        notify_peripheral.subscribe(&notify_tx_characteristic),
                                    )
                                    .await
                                    {
                                        Ok(Ok(())) => crate::diagnostic_log::event(
                                            "INFO",
                                            "telemetry.ble.notification_resubscribed",
                                            &format!("peripheral_id={notify_peripheral_id}"),
                                        ),
                                        Ok(Err(error)) => crate::diagnostic_log::event(
                                            "WARN",
                                            "telemetry.ble.notification_resubscribe_failed",
                                            &format!(
                                                "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                            ),
                                        ),
                                        Err(_) => crate::diagnostic_log::event(
                                            "WARN",
                                            "telemetry.ble.notification_resubscribe_timeout",
                                            &format!("peripheral_id={notify_peripheral_id}"),
                                        ),
                                    }
                                }
                                Ok(Err(error)) => crate::diagnostic_log::event(
                                    "WARN",
                                    "telemetry.ble.notification_reopen_failed",
                                    &format!(
                                        "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                    ),
                                ),
                                Err(_) => crate::diagnostic_log::event(
                                    "WARN",
                                    "telemetry.ble.notification_reopen_timeout",
                                    &format!("peripheral_id={notify_peripheral_id}"),
                                ),
                            }
                            tokio::time::sleep(Duration::from_secs(1)).await;
                            continue;
                        }
                        Err(_) => {
                            silent_intervals = silent_intervals.saturating_add(1);
                            match timeout(LINK_DISCONNECT_TIMEOUT, notify_peripheral.is_connected())
                                .await
                            {
                                Ok(Ok(true)) => {
                                    if silent_intervals == 1 || silent_intervals.is_multiple_of(5) {
                                        crate::diagnostic_log::event(
                                            "WARN",
                                            "telemetry.ble.idle_but_connected",
                                            &format!(
                                                "peripheral_id={notify_peripheral_id} silent_ms={} intervals={silent_intervals}",
                                                notification_idle_timeout.as_millis()
                                            ),
                                        );
                                    }
                                    continue;
                                }
                                Ok(Ok(false)) => {
                                    break "蓝牙设备已断开连接";
                                }
                                Ok(Err(error)) => {
                                    crate::diagnostic_log::event(
                                        "WARN",
                                        "telemetry.ble.idle_probe_failed",
                                        &format!(
                                            "peripheral_id={notify_peripheral_id} raw_error={error:?}"
                                        ),
                                    );
                                    continue;
                                }
                                Err(_) => {
                                    crate::diagnostic_log::event(
                                        "WARN",
                                        "telemetry.ble.idle_probe_timeout",
                                        &format!("peripheral_id={notify_peripheral_id}"),
                                    );
                                    continue;
                                }
                            }
                        }
                    };
                    for decoded in frame_decoder.push(&notification.value) {
                        match decoded {
                            Ok(frame) => {
                                let session_id = format!("ble:{}", notify_peripheral.id());
                                let _ = notify_app.emit(
                                    "device-frame",
                                    DeviceFrameEvent::new(session_id, &frame),
                                );
                                let _ = response_sender.send(frame.clone());
                                match CprFrame::try_from(&frame) {
                                    Ok(cpr_frame) => {
                                        emit_decoded_frame(
                                            &notify_app,
                                            &notify_peripheral,
                                            &notify_rx_characteristic,
                                            rx_write_type,
                                            &cpr_frame,
                                        )
                                        .await;
                                    }
                                    Err(crate::cpr_protocol::ProtocolError::BadProfile) => {}
                                    Err(error) => {
                                        let _ = emit_connection_state(
                                            &notify_app,
                                            "error",
                                            Some(&notify_peripheral_id),
                                            Some(&format!("无法解析 CPR 蓝牙数据：{error:?}")),
                                        );
                                    }
                                }
                            }
                            Err(error) => {
                                let _ = emit_connection_state(
                                    &notify_app,
                                    "error",
                                    Some(&notify_peripheral_id),
                                    Some(&format!("无法解码蓝牙帧：{error:?}")),
                                );
                            }
                        }
                    }
                };

                if clear_connection_if_current(&notify_inner, &notify_peripheral_id, generation)
                    .await
                {
                    crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.ble.disconnected",
                        &format!(
                            "peripheral_id={notify_peripheral_id} message={disconnect_message:?}"
                        ),
                    );
                    disconnect_peripheral_bounded(&notify_peripheral).await;

                    let _ = emit_connection_state(
                        &notify_app,
                        "disconnected",
                        Some(&notify_peripheral_id),
                        Some(disconnect_message),
                    );
                }
            },
        ));

        {
            let mut inner = self.inner.lock().await;
            if inner.generation == generation
                && inner.peripheral_id.as_deref() == Some(request.peripheral_id.as_str())
            {
                inner.notify_task = Some(notify_task);
            } else {
                notify_task.abort();
                return Err("蓝牙通知流在连接完成前结束".to_string());
            }
        }

        let connection_result = match self.authenticate(pairing_pin.as_str()).await {
            Ok(()) => self.hello(&request).await,
            Err(error)
                if pairing_pin_source == PairingPinSource::EncryptedStore
                    && error.invalidates_stored_pin() =>
            {
                let _ =
                    crate::trusted_credentials::delete_pairing_pin(&request.peripheral_id).await;
                Err(pairing_pin_required(format!(
                    "保存的加密凭据已失效，请重新输入 PIN：{error}"
                )))
            }
            Err(error) => Err(error.to_string()),
        };
        let connected = match connection_result {
            Ok(connected) => connected,
            Err(error) => {
                log_ble_connect_failure(&request.peripheral_id, "authentication_or_hello", &error);
                let _ = self.disconnect_inner().await;
                let _ = emit_connection_state(
                    &app,
                    "error",
                    Some(&request.peripheral_id),
                    Some(&error),
                );
                return Err(error);
            }
        };

        let trusted_record = TrustedDeviceRecord {
            peripheral_id: request.peripheral_id.clone(),
            advertised_name: request.advertised_name.clone(),
            alias: request.alias.clone(),
            last_connected_at: request.last_connected_at.clone(),
            trusted: true,
        };
        if request.remember_trust
            && pairing_pin_source == PairingPinSource::Provided
            && let Err(error) = crate::trusted_credentials::store_pairing_pin(
                &request.peripheral_id,
                pairing_pin.as_str(),
            )
            .await
        {
            let _ = self.disconnect_inner().await;
            let _ =
                emit_connection_state(&app, "error", Some(&request.peripheral_id), Some(&error));
            return Err(error);
        }
        if request.remember_trust
            && let Err(error) = trusted_store.upsert(trusted_record)
        {
            let _ = self.disconnect_inner().await;
            let _ =
                emit_connection_state(&app, "error", Some(&request.peripheral_id), Some(&error));
            return Err(error);
        }

        emit_connection_state(
            &app,
            "connected",
            Some(&connected.peripheral_id),
            Some("蓝牙设备已连接"),
        )?;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.ble.connect.completed",
            &format!("peripheral_id={}", connected.peripheral_id),
        );

        Ok(connected)
    }

    pub async fn disconnect(&self) -> Result<(), String> {
        let _operation = self.lifecycle.lock().await;
        self.disconnect_inner().await
    }

    async fn disconnect_inner(&self) -> Result<(), String> {
        let (notify_task, peripheral, peripheral_id, notify_characteristic, app, had_connection) = {
            let mut inner = self.inner.lock().await;
            let had_connection = inner.notify_task.is_some()
                || inner.peripheral.is_some()
                || inner.peripheral_id.is_some();
            if had_connection {
                inner.generation = next_generation(inner.generation);
            }
            (
                inner.notify_task.take(),
                inner.peripheral.clone(),
                inner.peripheral_id.clone(),
                inner.notify_characteristic.clone(),
                inner.app.clone(),
                had_connection,
            )
        };

        if let Some(task) = notify_task {
            task.abort();
            // `abort()` 只发出取消请求。必须等待通知任务真正退出，避免它正在执行的
            // notifications()/subscribe() 重开与下面的 unsubscribe()/disconnect() 交错。
            let _ = timeout(LINK_DISCONNECT_TIMEOUT, task).await;
        }

        if let Some(peripheral) = peripheral.as_ref() {
            let diagnostic_id = peripheral_id.as_deref().unwrap_or("unknown");
            crate::diagnostic_log::event(
                "INFO",
                "telemetry.ble.disconnect.started",
                &format!("peripheral_id={diagnostic_id}"),
            );
            if let Some(characteristic) = notify_characteristic.as_ref()
                && matches!(
                    timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await,
                    Ok(Ok(true))
                )
            {
                match timeout(
                    LINK_DISCONNECT_TIMEOUT,
                    peripheral.unsubscribe(characteristic),
                )
                .await
                {
                    Ok(Ok(())) => crate::diagnostic_log::event(
                        "INFO",
                        "telemetry.ble.notification_unsubscribed",
                        &format!("peripheral_id={diagnostic_id}"),
                    ),
                    Ok(Err(error)) => crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.ble.notification_unsubscribe_failed",
                        &format!("peripheral_id={diagnostic_id} raw_error={error:?}"),
                    ),
                    Err(_) => crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.ble.notification_unsubscribe_timeout",
                        &format!("peripheral_id={diagnostic_id}"),
                    ),
                }
            }
            disconnect_peripheral_confirmed(peripheral).await?;
            crate::diagnostic_log::event(
                "INFO",
                "telemetry.ble.disconnect.confirmed",
                &format!("peripheral_id={diagnostic_id}"),
            );
            // CoreBluetooth 已确认物理断开后，给设备侧 BLE URC/广播恢复一个很短的
            // 收敛窗口，避免用户紧接着重连时撞上旧连接状态。
            tokio::time::sleep(LINK_DISCONNECT_SETTLE_DELAY).await;
        }

        {
            let mut inner = self.inner.lock().await;
            inner.peripheral = None;
            inner.peripheral_id = None;
            inner.notify_characteristic = None;
            inner.rx_characteristic = None;
            inner.rx_write_type = None;
        }

        if had_connection && let Some(app) = app {
            emit_connection_state(
                &app,
                "disconnected",
                peripheral_id.as_deref(),
                Some("蓝牙设备已断开"),
            )?;
        }

        Ok(())
    }

    pub async fn write_command(&self, frame_type: FrameType) -> Result<(), String> {
        let response = self
            .send_frame_and_wait(frame_type, &[FrameType::Ack, FrameType::Nack])
            .await?;
        match response.frame_type() {
            FrameType::Ack => Ok(()),
            FrameType::Nack => Err("设备拒绝蓝牙命令".to_string()),
            _ => Err(format!("设备返回了意外响应：{:?}", response.frame_type())),
        }
    }

    pub async fn get_status(&self, peripheral_id: &str) -> Result<Option<BleStatusEvent>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let response = self
            .send_frame_and_wait(FrameType::GetStatus, &[FrameType::Status])
            .await?;
        decode_status_snapshot(&format!("ble:{peripheral_id}"), &response)
    }

    pub async fn get_battery(&self, _peripheral_id: &str) -> Result<BleBatteryDetails, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let response = self
            .send_frame_and_wait(FrameType::GetBattery, &[FrameType::Battery])
            .await?;
        let battery = BatteryPayload::decode(response.payload())
            .map_err(|error| format!("无法解码电池详情响应：{error:?}"))?;
        Ok(battery_details(battery))
    }

    async fn get_usage_time(&self) -> Result<UsageTimeDetails, String> {
        let _operation = self.lifecycle.lock().await;
        if self.inner.lock().await.profile_id != CPR_PROFILE_ID {
            return Err("此设备不支持使用时长查询".into());
        }
        let response = self
            .send_frame_with_payload_and_wait(
                FrameType::GetUsageTime,
                &[0],
                &[FrameType::UsageTime],
                RESPONSE_RETRIES,
            )
            .await?;
        let first = UsageTimePage::decode(response.payload(), 0)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        let response = self
            .send_frame_with_payload_and_wait(
                FrameType::GetUsageTime,
                &[1, first.token],
                &[FrameType::UsageTime],
                RESPONSE_RETRIES,
            )
            .await?;
        let second = UsageTimePage::decode(response.payload(), 1)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        let response = self
            .send_frame_with_payload_and_wait(
                FrameType::GetUsageTime,
                &[2, first.token],
                &[FrameType::UsageTime],
                RESPONSE_RETRIES,
            )
            .await?;
        let third = UsageTimePage::decode(response.payload(), 2)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        first
            .combine(second, third)
            .map_err(|_| "设备使用时长快照不一致，请重试".to_string())
    }

    pub async fn load_history(&self, limit: usize) -> Result<Vec<HistoricalLogDto>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let limit = limit.min(HISTORY_LOG_LIMIT_MAX);
        let mut logs = Vec::with_capacity(limit);
        let mut day_index = 0u16;
        let mut total_days = u16::MAX;

        while logs.len() < limit && day_index < total_days {
            let response = self
                .send_frame_with_payload_timeout_and_wait(
                    FrameType::LogDayRequest,
                    &day_index.to_le_bytes(),
                    &[FrameType::LogDay],
                    RESPONSE_RETRIES,
                    LOG_QUERY_TIMEOUT,
                )
                .await?;
            let day = LogDayPayload::decode(response.payload())
                .map_err(|error| format!("无法解码日志日期响应：{error:?}"))?;
            total_days = day.total_days;
            if !day.valid {
                break;
            }

            for offset in 0..day.record_count {
                let record_index = crate::cpr_protocol::stored_log_index(day.record_count, offset);
                if logs.len() >= limit {
                    break;
                }
                let mut request = [0u8; 8];
                request[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                request[4..].copy_from_slice(&record_index.to_le_bytes());
                let record = self.request_stored_log(profile_id, &request).await?;
                logs.push(historical_log(
                    profile_id,
                    day.date_yyyymmdd,
                    record_index,
                    record,
                ));
            }
            day_index = day_index.saturating_add(1);
        }

        Ok(logs)
    }

    pub async fn load_history_page(
        &self,
        request: BleHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        validate_history_filters(profile_id, &request.filters)?;
        if !self.history_request_is_current(request.request_id) {
            return Err("日志查询已被新的请求取消".to_string());
        }
        if (request.count_only || request.skip_records > 0)
            && (!crate::history_date::has_date_buckets(profile_id)
                || !matches!(request.filters.level.as_str(), "" | "all")
                || request.filters.module_id.is_some()
                || request.filters.event_code.is_some()
                || (request.count_only && request.cursor.is_some()))
        {
            return Err("目录定位仅支持日期筛选，目录计数必须从头开始".to_string());
        }
        let mut skip_records = request.skip_records;
        let mut counted_records = request.count_only.then_some(0u32);
        let page_size = request.page_size.clamp(1, 50);
        let scan_size = request.scan_size.clamp(1, HISTORY_SCAN_BATCH_MAX);
        let mut cursor = request.cursor.unwrap_or_default();
        let mut records = Vec::with_capacity(page_size);
        let mut total_days = u16::MAX;
        let mut scanned_records = 0u32;

        'days: while cursor.day_index < total_days {
            if !self.history_request_is_current(request.request_id) {
                return Err("日志查询已被新的请求取消".to_string());
            }
            let mut day = self.request_history_day(cursor.day_index).await?;
            if !self.history_request_is_current(request.request_id) {
                return Err("日志查询已被新的请求取消".to_string());
            }
            total_days = day.total_days;
            if cursor.date_yyyymmdd.is_none()
                && let Some(before_date) = cursor.before_date_yyyymmdd
                && (!day.valid || day.date_yyyymmdd >= before_date)
            {
                let mut found = None;
                for day_index in 0..total_days {
                    if !self.history_request_is_current(request.request_id) {
                        return Err("日志查询已被新的请求取消".to_string());
                    }
                    let candidate = self.request_history_day(day_index).await?;
                    if candidate.valid && candidate.date_yyyymmdd < before_date {
                        found = Some((day_index, candidate));
                        break;
                    }
                }
                let Some((day_index, candidate)) = found else {
                    break 'days;
                };
                cursor.day_index = day_index;
                day = candidate;
                total_days = day.total_days;
            }
            if let Some(expected_date) = cursor.date_yyyymmdd
                && (!day.valid || day.date_yyyymmdd != expected_date)
            {
                let mut found = None;
                for day_index in 0..total_days {
                    if !self.history_request_is_current(request.request_id) {
                        return Err("日志查询已被新的请求取消".to_string());
                    }
                    let candidate = self.request_history_day(day_index).await?;
                    if candidate.valid && candidate.date_yyyymmdd == expected_date {
                        found = Some((day_index, candidate));
                        break;
                    }
                }
                let Some((day_index, candidate)) = found else {
                    return Err("日志分页位置已被设备保留策略移除，请重新查询".to_string());
                };
                cursor.day_index = day_index;
                day = candidate;
                total_days = day.total_days;
            }
            if !day.valid {
                break;
            }
            // The day directory already supplies the date: do not fetch records
            // that cannot match the requested range.
            if crate::history_date::has_date_buckets(profile_id)
                && crate::history_date::past_start(day.date_yyyymmdd, &request.filters.start_date)
            {
                break;
            }
            if crate::history_date::has_date_buckets(profile_id)
                && !crate::history_date::matches(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                    &request.filters.end_date,
                )
            {
                cursor.day_index = cursor.day_index.saturating_add(1);
                cursor.record_offset = 0;
                cursor.date_yyyymmdd = None;
                cursor.snapshot_record_count = None;
                cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                continue;
            }
            if cursor.date_yyyymmdd.is_none() {
                cursor.date_yyyymmdd = Some(day.date_yyyymmdd);
                cursor.snapshot_record_count = Some(day.record_count);
            }
            let snapshot_record_count = cursor.snapshot_record_count.unwrap_or(day.record_count);
            if day.record_count < snapshot_record_count
                || cursor.record_offset > snapshot_record_count
            {
                return Err("日志日期内容已变化，请重新查询".to_string());
            }
            if let Some(count) = counted_records.as_mut() {
                *count = count
                    .checked_add(snapshot_record_count)
                    .ok_or_else(|| "日志总数超出支持范围".to_string())?;
                cursor.record_offset = snapshot_record_count;
            }
            let skipped = skip_records.min(snapshot_record_count - cursor.record_offset);
            skip_records -= skipped;
            cursor.record_offset += skipped;
            while cursor.record_offset < snapshot_record_count {
                if !self.history_request_is_current(request.request_id) {
                    return Err("日志查询已被新的请求取消".to_string());
                }
                let record_index = crate::cpr_protocol::stored_log_index(
                    snapshot_record_count,
                    cursor.record_offset,
                );
                let mut payload = [0u8; 8];
                payload[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                payload[4..].copy_from_slice(&record_index.to_le_bytes());
                let stored = self.request_stored_log(profile_id, &payload).await?;
                if !self.history_request_is_current(request.request_id) {
                    return Err("日志查询已被新的请求取消".to_string());
                }
                cursor.record_offset += 1;
                scanned_records = scanned_records.saturating_add(1);
                let record = historical_log(profile_id, day.date_yyyymmdd, record_index, stored);
                if history_matches(&record, &request.filters) {
                    records.push(record);
                    if records.len() == page_size {
                        if cursor.record_offset >= snapshot_record_count {
                            cursor.day_index = cursor.day_index.saturating_add(1);
                            cursor.record_offset = 0;
                            cursor.date_yyyymmdd = None;
                            cursor.snapshot_record_count = None;
                            cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                        }
                        let has_more = cursor.day_index < total_days;
                        return Ok(HistoryPageDto {
                            records,
                            next_cursor: has_more.then_some(cursor),
                            scanned_records,
                            counted_records,
                        });
                    }
                }
                if scanned_records >= scan_size {
                    if cursor.record_offset >= snapshot_record_count {
                        cursor.day_index = cursor.day_index.saturating_add(1);
                        cursor.record_offset = 0;
                        cursor.date_yyyymmdd = None;
                        cursor.snapshot_record_count = None;
                        cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                    }
                    return Ok(HistoryPageDto {
                        records,
                        next_cursor: (cursor.day_index < total_days).then_some(cursor),
                        scanned_records,
                        counted_records,
                    });
                }
            }
            cursor.day_index = cursor.day_index.saturating_add(1);
            cursor.record_offset = 0;
            cursor.date_yyyymmdd = None;
            cursor.snapshot_record_count = None;
            cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
        }
        Ok(HistoryPageDto {
            records,
            next_cursor: None,
            scanned_records,
            counted_records,
        })
    }

    /// Profile 3 records span STORED_LOG and STORED_LOG_DETAIL; both are read
    /// before a record is listed or exported.
    async fn request_stored_log(
        &self,
        profile_id: u16,
        request: &[u8; 8],
    ) -> Result<StoredLogPayload, String> {
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::StoredLogRequest,
                request,
                &[FrameType::StoredLog],
                RESPONSE_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let mut record = StoredLogPayload::decode_for_profile(profile_id, response.payload())
            .map_err(|error| format!("无法解码历史日志响应：{error:?}"))?;
        if profile_id == INJECTION_PROFILE_ID {
            let detail = self
                .send_frame_with_payload_timeout_and_wait(
                    FrameType::StoredLogDetailRequest,
                    request,
                    &[FrameType::StoredLogDetail],
                    RESPONSE_RETRIES,
                    LOG_QUERY_TIMEOUT,
                )
                .await?;
            record.injection = Some(
                InjectionLogDetail::decode(response.payload(), detail.payload())
                    .map_err(|error| format!("无法解码历史日志详情响应：{error:?}"))?,
            );
        }
        Ok(record)
    }

    async fn request_history_day(&self, day_index: u16) -> Result<LogDayPayload, String> {
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogDayRequest,
                &day_index.to_le_bytes(),
                &[FrameType::LogDay],
                RESPONSE_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        LogDayPayload::decode(response.payload())
            .map_err(|error| format!("无法解码日志日期响应：{error:?}"))
    }

    pub async fn load_log_storage(&self) -> Result<LogStorageDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogStorageRequest,
                &[],
                &[FrameType::LogStorage],
                LOG_QUERY_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let storage = LogStoragePayload::decode(response.payload())
            .map_err(|error| format!("无法解码日志存储响应：{error:?}"))?;
        if profile_id == crate::cpr_protocol::INJECTION_PROFILE_ID {
            return Ok(log_storage_dto(
                storage,
                LogModuleUsagePayload {
                    module_records: Vec::new(),
                },
            ));
        }
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogModuleUsageRequest,
                &[],
                &[FrameType::LogModuleUsage],
                LOG_QUERY_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let usage = LogModuleUsagePayload::decode_for_profile(profile_id, response.payload())
            .map_err(|error| format!("无法解码日志模块占用响应：{error:?}"))?;
        Ok(log_storage_dto(storage, usage))
    }

    pub async fn wifi_scan(&self) -> Result<Vec<BleWifiNetworkDto>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = CprFrame::new_for_profile(profile_id, FrameType::WifiScanRequest, seq, &[])
            .map_err(|_| "无法创建 WiFi 扫描请求".to_string())?;
        let mut responses = self.responses.subscribe();
        self.write_frame(&frame).await?;

        timeout(WIFI_OPERATION_TIMEOUT, async {
            let mut payload = Vec::<u8>::new();
            let mut received = Vec::<bool>::new();
            loop {
                let response = wait_for_response(
                    &mut responses,
                    profile_id,
                    seq,
                    &[FrameType::WifiScanResult],
                )
                .await?;
                let chunk = response.payload();
                if chunk.len() < 3 {
                    return Err("设备返回的 WiFi 扫描结果长度无效".to_string());
                }
                if chunk[0] != 0 {
                    return Err("设备 WiFi 扫描失败，请重试".to_string());
                }

                let total_len = usize::from(chunk[1]);
                let offset = usize::from(chunk[2]);
                let data = &chunk[3..];
                if total_len == 0 || offset > total_len || data.len() > total_len - offset {
                    return Err("设备返回的 WiFi 扫描分片无效".to_string());
                }
                if payload.is_empty() {
                    payload.resize(total_len, 0);
                    received.resize(total_len, false);
                } else if payload.len() != total_len {
                    return Err("设备返回的 WiFi 扫描总长度发生变化".to_string());
                }
                payload[offset..offset + data.len()].copy_from_slice(data);
                received[offset..offset + data.len()].fill(true);
                if received.iter().all(|value| *value) {
                    return parse_wifi_scan_payload(&payload);
                }
            }
        })
        .await
        .map_err(|_| "等待设备 WiFi 扫描完成超时".to_string())?
    }

    pub async fn wifi_provision(
        &self,
        ssid: &str,
        password: &str,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let _lifecycle = self.lifecycle.lock().await;
        let ssid = ssid.as_bytes();
        let password = password.as_bytes();
        validate_wifi_credentials(ssid, password)?;

        self.send_frame_with_payload_and_wait(
            FrameType::WifiProvisionBegin,
            &[ssid.len() as u8, password.len() as u8],
            &[FrameType::Ack],
            RESPONSE_RETRIES,
        )
        .await?;

        let mut credentials = Vec::with_capacity(ssid.len() + password.len());
        credentials.extend_from_slice(ssid);
        credentials.extend_from_slice(password);
        for (offset, chunk) in credentials.chunks(WIFI_CREDENTIAL_CHUNK_LEN).enumerate() {
            let byte_offset = offset * WIFI_CREDENTIAL_CHUNK_LEN;
            let mut payload = Vec::with_capacity(chunk.len() + 1);
            payload.push(byte_offset as u8);
            payload.extend_from_slice(chunk);
            self.send_frame_with_payload_and_wait(
                FrameType::WifiProvisionChunk,
                &payload,
                &[FrameType::Ack],
                RESPONSE_RETRIES,
            )
            .await?;
        }

        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = CprFrame::new_for_profile(profile_id, FrameType::WifiProvisionCommit, seq, &[])
            .map_err(|_| "无法创建 WiFi 配网提交请求".to_string())?;
        let mut responses = self.responses.subscribe();
        self.write_frame(&frame).await?;
        let response = timeout(
            WIFI_OPERATION_TIMEOUT,
            wait_for_response(
                &mut responses,
                profile_id,
                seq,
                &[FrameType::WifiProvisionResult],
            ),
        )
        .await
        .map_err(|_| BleWifiProvisionError::TimedOut)??;
        parse_wifi_provision_result(response.payload())
    }

    async fn remember_app(&self, app: AppHandle) {
        self.inner.lock().await.app = Some(app);
    }

    async fn adapter(&self) -> Result<Adapter, String> {
        if let Some(adapter) = self.inner.lock().await.adapter.clone() {
            return Ok(adapter);
        }

        let manager = Manager::new()
            .await
            .map_err(|error| format!("无法初始化蓝牙管理器：{error}"))?;
        let adapters = manager
            .adapters()
            .await
            .map_err(|error| format!("无法枚举蓝牙适配器：{error}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "未找到可用的蓝牙适配器".to_string())?;

        let mut inner = self.inner.lock().await;
        inner.manager = Some(manager);
        inner.adapter = Some(adapter.clone());

        Ok(adapter)
    }

    async fn find_peripheral(
        &self,
        adapter: &Adapter,
        peripheral_id: &str,
    ) -> Result<Peripheral, String> {
        if let Some(peripheral) = find_peripheral_by_id(adapter, peripheral_id).await? {
            return Ok(peripheral);
        }

        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|error| format!("无法开始蓝牙扫描：{error}"))?;
        tokio::time::sleep(SCAN_DURATION).await;
        let peripheral = match find_peripheral_by_id(adapter, peripheral_id).await {
            Ok(Some(peripheral)) => Ok(peripheral),
            Ok(None) => Err("未找到选中的蓝牙设备".to_string()),
            Err(error) => Err(error),
        };
        let _ = adapter.stop_scan().await;

        peripheral
    }

    async fn hello(&self, request: &BleConnectRequest) -> Result<BleConnectedDto, String> {
        let response = self
            .send_frame_and_wait(FrameType::Hello, &[FrameType::HelloAck])
            .await?;
        connected_dto_from_hello_ack(request, &response)
    }

    async fn authenticate(&self, pairing_pin: &str) -> Result<(), BleAuthenticationError> {
        let response = self
            .send_frame_with_payload_and_wait(
                FrameType::AuthRequest,
                pairing_pin.as_bytes(),
                &[FrameType::AuthResult],
                0,
            )
            .await
            .map_err(BleAuthenticationError::Transport)?;

        decode_authentication_result(response.payload())
    }

    async fn send_frame_and_wait(
        &self,
        frame_type: FrameType,
        expected: &[FrameType],
    ) -> Result<CprFrame, String> {
        self.send_frame_with_payload_and_wait(frame_type, &[], expected, RESPONSE_RETRIES)
            .await
    }

    async fn send_frame_with_payload_and_wait(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        response_retries: usize,
    ) -> Result<CprFrame, String> {
        self.send_frame_with_payload_timeout_and_wait(
            frame_type,
            payload,
            expected,
            response_retries,
            RESPONSE_TIMEOUT,
        )
        .await
    }

    async fn send_frame_with_payload_timeout_and_wait(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        response_retries: usize,
        response_timeout: Duration,
    ) -> Result<CprFrame, String> {
        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = CprFrame::new_for_profile(profile_id, frame_type, seq, payload)
            .map_err(|error| format!("无法创建蓝牙命令帧：{error:?}"))?;

        for attempt in 0..=response_retries {
            let mut responses = self.responses.subscribe();
            self.write_frame(&frame).await?;

            match timeout(
                response_timeout,
                wait_for_response(&mut responses, profile_id, seq, expected),
            )
            .await
            {
                Ok(Ok(response)) => return Ok(response),
                Ok(Err(error)) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.ble.protocol.response_error",
                        &format!(
                            "frame_type={:?} seq={seq} attempt={} raw_error={error:?}",
                            frame.frame_type(),
                            attempt + 1
                        ),
                    );
                    return Err(error);
                }
                Err(_) if attempt < response_retries => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.ble.protocol.retry",
                        &format!(
                            "frame_type={:?} seq={seq} attempt={} timeout_ms={}",
                            frame.frame_type(),
                            attempt + 1,
                            response_timeout.as_millis()
                        ),
                    );
                    continue;
                }
                Err(_) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.ble.protocol.timeout",
                        &format!(
                            "frame_type={:?} seq={seq} attempts={} timeout_ms={}",
                            frame.frame_type(),
                            response_retries + 1,
                            response_timeout.as_millis()
                        ),
                    );
                    return Err(format!(
                        "等待蓝牙响应超时：{:?} seq={seq}",
                        frame.frame_type()
                    ));
                }
            }
        }

        Err(format!(
            "等待蓝牙响应失败：{:?} seq={seq}",
            frame.frame_type()
        ))
    }

    async fn write_frame(&self, frame: &CprFrame) -> Result<(), String> {
        self.write_device_frame(&frame.to_device_frame()).await
    }

    async fn write_device_frame(&self, frame: &DeviceFrame) -> Result<(), String> {
        let (peripheral, characteristic, write_type) = {
            let inner = self.inner.lock().await;
            let peripheral = inner
                .peripheral
                .clone()
                .ok_or_else(|| "蓝牙设备未连接".to_string())?;
            let characteristic = inner
                .rx_characteristic
                .clone()
                .ok_or_else(|| "蓝牙写入特征未就绪".to_string())?;
            let write_type = inner
                .rx_write_type
                .ok_or_else(|| "蓝牙写入方式未就绪".to_string())?;
            (peripheral, characteristic, write_type)
        };

        let encoded = encode_ble_write(frame)?;
        peripheral
            .write(&characteristic, &encoded, write_type)
            .await
            .map_err(|error| format!("无法写入蓝牙命令：{error}"))?;
        Ok(())
    }

    async fn next_seq(&self) -> u8 {
        let mut inner = self.inner.lock().await;
        let seq = inner.next_seq;
        inner.next_seq = inner.next_seq.wrapping_add(1);
        if inner.next_seq == 0 {
            inner.next_seq = 1;
        }
        seq
    }
}

fn decode_authentication_result(payload: &[u8]) -> Result<(), BleAuthenticationError> {
    match payload {
        [0] => Ok(()),
        [1] => Err(BleAuthenticationError::InvalidPin),
        [2] => Err(BleAuthenticationError::Locked),
        [3] => Err(BleAuthenticationError::PairingRequired),
        _ => Err(BleAuthenticationError::InvalidResponse),
    }
}

fn validate_pairing_pin(pairing_pin: &str) -> Result<(), String> {
    if pairing_pin.len() == PAIRING_PIN_LEN && pairing_pin.bytes().all(|byte| byte.is_ascii_digit())
    {
        Ok(())
    } else {
        Err("蓝牙密码错误".to_string())
    }
}

fn pairing_pin_required(message: impl AsRef<str>) -> String {
    format!("PAIRING_PIN_REQUIRED:{}", message.as_ref())
}

/// Whether this connection may authenticate from the Bluetooth trusted store.
///
/// WiFi provisioning opts out, so a Bluetooth pairing can never silently supply
/// the PIN for an onboarding run the user started from the WiFi flow.
fn may_reuse_stored_trust(
    request: &BleConnectRequest,
    trusted_devices: &[TrustedDeviceRecord],
) -> bool {
    request.remember_trust
        && trusted_devices
            .iter()
            .any(|device| device.trusted && device.peripheral_id == request.peripheral_id)
}

async fn resolve_pairing_pin(
    request: &BleConnectRequest,
    is_trusted: bool,
) -> Result<(zeroize::Zeroizing<String>, PairingPinSource), String> {
    if let Some(pairing_pin) = request
        .pairing_pin
        .as_deref()
        .filter(|pairing_pin| !pairing_pin.is_empty())
    {
        validate_pairing_pin(pairing_pin)?;
        return Ok((
            zeroize::Zeroizing::new(pairing_pin.to_owned()),
            PairingPinSource::Provided,
        ));
    }

    if !is_trusted {
        return Err(pairing_pin_required("首次连接需要输入设备 PIN"));
    }

    let pairing_pin = crate::trusted_credentials::load_pairing_pin(&request.peripheral_id)
        .await
        .map_err(|error| {
            pairing_pin_required(format!("无法读取加密凭据，请重新输入 PIN：{error}"))
        })?
        .ok_or_else(|| pairing_pin_required("加密凭据尚未保存，请重新输入 PIN"))?;
    validate_pairing_pin(pairing_pin.as_str())
        .map_err(|error| pairing_pin_required(format!("加密凭据无效，请重新输入 PIN：{error}")))?;
    Ok((pairing_pin, PairingPinSource::EncryptedStore))
}

fn validate_wifi_credentials(ssid: &[u8], password: &[u8]) -> Result<(), String> {
    if ssid.is_empty() || ssid.len() > WIFI_SSID_MAX_LEN {
        return Err(format!(
            "WiFi 名称必须为 1–{WIFI_SSID_MAX_LEN} 个 UTF-8 字节"
        ));
    }
    if password.len() > WIFI_PASSWORD_MAX_LEN {
        return Err(format!(
            "WiFi 密码不能超过 {WIFI_PASSWORD_MAX_LEN} 个 UTF-8 字节"
        ));
    }
    if ssid.iter().chain(password).any(u8::is_ascii_control) {
        return Err("WiFi 名称和密码不能包含控制字符".to_string());
    }
    Ok(())
}

fn parse_wifi_scan_payload(payload: &[u8]) -> Result<Vec<BleWifiNetworkDto>, String> {
    let Some(&count) = payload.first() else {
        return Err("设备返回了空的 WiFi 扫描结果".to_string());
    };
    let mut cursor = 1usize;
    let mut networks = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        if cursor + 4 > payload.len() {
            return Err("设备返回的 WiFi 扫描记录被截断".to_string());
        }
        let ssid_len = usize::from(payload[cursor]);
        let rssi = payload[cursor + 1] as i8;
        let channel = payload[cursor + 2];
        let security = payload[cursor + 3];
        cursor += 4;
        if ssid_len == 0 || cursor + ssid_len > payload.len() {
            return Err("设备返回的 WiFi 名称长度无效".to_string());
        }
        let ssid = String::from_utf8(payload[cursor..cursor + ssid_len].to_vec())
            .map_err(|_| "设备返回的 WiFi 名称不是有效 UTF-8".to_string())?;
        cursor += ssid_len;
        networks.push(BleWifiNetworkDto {
            ssid,
            rssi,
            channel,
            security,
        });
    }
    Ok(networks)
}

fn parse_wifi_provision_result(
    payload: &[u8],
) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
    if payload.len() != 9 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 配网结果长度无效".to_string(),
        ));
    }
    if payload[0] > 1 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 配网结果状态无效".to_string(),
        ));
    }
    let error_code = u16::from_le_bytes([payload[1], payload[2]]);
    if payload[0] != 0 {
        return Err(BleWifiProvisionError::DeviceReported(error_code));
    }
    let address = Ipv4Addr::new(payload[3], payload[4], payload[5], payload[6]);
    if !valid_device_ipv4(address) {
        return Err(BleWifiProvisionError::Transport(
            "设备未返回有效的 WiFi 地址".to_string(),
        ));
    }
    let port = u16::from_le_bytes([payload[7], payload[8]]);
    if port == 0 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 服务端口无效".to_string(),
        ));
    }
    Ok(BleWifiProvisionResultDto {
        host: address.to_string(),
        port,
    })
}

fn wifi_provision_error_message(error_code: u16) -> &'static str {
    match error_code {
        45 => "WiFi 名称或密码不正确",
        64 => "设备 WiFi 模组尚未就绪",
        65 => "设备 WiFi 工作模式不支持接入网络",
        66 | 0x0106 => "WiFi 关联失败，请确认热点密码或热点兼容性",
        67 => "设备已连接 WiFi，但未获取到网络地址",
        68 => "设备无法识别目标 WiFi 的加密方式",
        69 => "设备未扫描到目标 WiFi，请确认热点已开启 2.4 GHz 或兼容模式",
        70 => "设备启动 WiFi 扫描失败",
        0x0101 => "设备 WiFi 模组发送数据失败",
        0x0102 => "设备 WiFi 模组接收数据失败",
        0x0103 => "设备无法生成 WiFi 连接指令",
        0x0104 => "设备 WiFi 模组响应无效",
        0x0105 => "等待设备 WiFi 模组响应超时",
        0x0107 => "WiFi 连接操作已被新的设置替换",
        _ => "设备 WiFi 模组报告连接失败",
    }
}

#[tauri::command]
pub async fn ble_scan(
    app: AppHandle,
    state: State<'_, DesktopBleState>,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<BleDeviceDto>, String> {
    crate::diagnostic_log::operation("ble_scan", diagnostic_context, false, async {
        state.scan(app).await
    })
    .await
}

#[tauri::command]
pub fn ble_trusted_devices(
    app: AppHandle,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<crate::trusted_devices::TrustedDeviceRecord>, String> {
    crate::diagnostic_log::operation_sync("ble_trusted_devices", diagnostic_context, true, || {
        crate::trusted_device_store(&app)?.list_trusted()
    })
}

#[tauri::command]
pub async fn ble_connect(
    app: AppHandle,
    state: State<'_, DesktopBleState>,
    request: BleConnectRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<BleConnectedDto, String> {
    crate::diagnostic_log::operation("ble_connect", diagnostic_context, false, async {
        state.connect(app, request).await
    })
    .await
}

#[tauri::command]
pub async fn ble_disconnect(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("ble_disconnect", diagnostic_context, false, async {
        state.disconnect(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_forget(
    app: AppHandle,
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("ble_forget", diagnostic_context, false, async {
        let mut errors = Vec::new();

        if let Err(error) = state.disconnect(&request.peripheral_id).await {
            errors.push(error);
        }
        match crate::trusted_device_store(&app) {
            Ok(store) => {
                if let Err(error) = store.remove(&request.peripheral_id) {
                    errors.push(error);
                }
            }
            Err(error) => errors.push(error),
        }
        if let Err(error) =
            crate::trusted_credentials::delete_pairing_pin(&request.peripheral_id).await
        {
            errors.push(error);
        }

        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("；"))
        }
    })
    .await
}

#[tauri::command]
pub async fn ble_wifi_scan(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<BleWifiNetworkDto>, String> {
    crate::diagnostic_log::operation("ble_wifi_scan", diagnostic_context, false, async {
        state.wifi_scan(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_start_stream(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("ble_start_stream", diagnostic_context, false, async {
        state
            .write_command(
                &request.peripheral_id,
                crate::cpr_protocol::FrameType::StartStream,
            )
            .await
    })
    .await
}

#[tauri::command]
pub async fn ble_get_status(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Option<BleStatusEvent>, String> {
    crate::diagnostic_log::operation("ble_get_status", diagnostic_context, true, async {
        state.get_status(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_get_battery(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<BleBatteryDetails, String> {
    crate::diagnostic_log::operation("ble_get_battery", diagnostic_context, true, async {
        state.get_battery(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_get_usage_time(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<UsageTimeDetails, String> {
    crate::diagnostic_log::operation("ble_get_usage_time", diagnostic_context, true, async {
        state.get_usage_time(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_load_history(
    state: State<'_, DesktopBleState>,
    request: BleHistoryRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<HistoricalLogDto>, String> {
    crate::diagnostic_log::operation("ble_load_history", diagnostic_context, false, async {
        state
            .load_history(&request.peripheral_id, request.limit)
            .await
    })
    .await
}

#[tauri::command]
pub async fn ble_load_history_page(
    state: State<'_, DesktopBleState>,
    request: BleHistoryPageRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<HistoryPageDto, String> {
    crate::diagnostic_log::operation("ble_load_history_page", diagnostic_context, true, async {
        state.load_history_page(request).await
    })
    .await
}

#[tauri::command]
pub async fn ble_load_log_storage(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<LogStorageDto, String> {
    crate::diagnostic_log::operation("ble_load_log_storage", diagnostic_context, true, async {
        state.load_log_storage(&request.peripheral_id).await
    })
    .await
}

#[tauri::command]
pub async fn ble_stop_stream(
    state: State<'_, DesktopBleState>,
    request: BleSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("ble_stop_stream", diagnostic_context, false, async {
        state
            .write_command(
                &request.peripheral_id,
                crate::cpr_protocol::FrameType::StopStream,
            )
            .await
    })
    .await
}

async fn find_peripheral_by_id(
    adapter: &Adapter,
    peripheral_id: &str,
) -> Result<Option<Peripheral>, String> {
    let peripherals = adapter
        .peripherals()
        .await
        .map_err(|error| format!("无法读取蓝牙设备列表：{error}"))?;

    Ok(peripherals
        .into_iter()
        .find(|peripheral| peripheral.id().to_string() == peripheral_id))
}

fn scan_advertisement_id(event: &CentralEvent) -> Option<&PeripheralId> {
    match event {
        CentralEvent::DeviceDiscovered(id) | CentralEvent::DeviceUpdated(id) => Some(id),
        CentralEvent::DeviceConnected(_)
        | CentralEvent::DeviceDisconnected(_)
        | CentralEvent::DeviceServicesModified(_)
        | CentralEvent::ManufacturerDataAdvertisement { .. }
        | CentralEvent::ServiceDataAdvertisement { .. }
        | CentralEvent::ServicesAdvertisement { .. }
        | CentralEvent::RssiUpdate { .. }
        | CentralEvent::StateUpdate(_) => None,
    }
}

fn encode_ble_write(frame: &DeviceFrame) -> Result<Vec<u8>, String> {
    let encoded = frame.encode();
    if encoded.len() > BLE_TRANSPARENT_WRITE_MAX_LEN {
        return Err(format!(
            "蓝牙命令帧长度 {} 字节，超过单次透明传输上限 {} 字节",
            encoded.len(),
            BLE_TRANSPARENT_WRITE_MAX_LEN
        ));
    }
    Ok(encoded)
}

fn discover_transparent_characteristics(
    peripheral: &Peripheral,
) -> Result<(Characteristic, Characteristic, WriteType), String> {
    let service_uuid = parse_uuid(TRANSPARENT_SERVICE_UUID)?;
    let tx_uuid = parse_uuid(TRANSPARENT_TX_UUID)?;
    let rx_uuid = parse_uuid(TRANSPARENT_RX_UUID)?;

    let has_service = peripheral
        .services()
        .iter()
        .any(|service| service.uuid == service_uuid);
    if !has_service {
        return Err("蓝牙设备未提供透明传输服务".to_string());
    }

    let characteristics = peripheral.characteristics();
    let tx_characteristic = characteristics
        .iter()
        .find(|characteristic| {
            characteristic.uuid == tx_uuid
                && characteristic.service_uuid == service_uuid
                && characteristic.properties.contains(CharPropFlags::NOTIFY)
        })
        .cloned()
        .ok_or_else(|| "蓝牙设备未提供透明传输通知特征".to_string())?;

    let rx_characteristic = characteristics
        .iter()
        .find(|characteristic| {
            characteristic.uuid == rx_uuid && characteristic.service_uuid == service_uuid
        })
        .cloned()
        .ok_or_else(|| "蓝牙设备未提供透明传输写入特征".to_string())?;
    let rx_write_type = if rx_characteristic.properties.contains(CharPropFlags::WRITE) {
        WriteType::WithResponse
    } else if rx_characteristic
        .properties
        .contains(CharPropFlags::WRITE_WITHOUT_RESPONSE)
    {
        WriteType::WithoutResponse
    } else {
        return Err("蓝牙透明传输 RX 特征不支持写入".to_string());
    };

    Ok((tx_characteristic, rx_characteristic, rx_write_type))
}

async fn wait_for_response(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
) -> Result<CprFrame, String> {
    loop {
        match responses.recv().await {
            Ok(device_frame) => {
                let profile_matches = device_frame.profile_id() == profile_id;
                let sequence_matches = device_frame.seq() == seq;
                if expected_contains_log_response(expected)
                    && (!profile_matches || !sequence_matches)
                    && (sequence_matches || is_log_response_opcode(device_frame.opcode()))
                {
                    let matcher = if !profile_matches {
                        "profile-mismatch"
                    } else {
                        "sequence-mismatch"
                    };
                    crate::diagnostic_log::event(
                        "DEBUG",
                        "telemetry.ble.protocol.rx",
                        &format!(
                            "profile_id=0x{:04X} opcode=0x{:02X} seq={} payload_len={} matcher={matcher}",
                            device_frame.profile_id(),
                            device_frame.opcode(),
                            device_frame.seq(),
                            device_frame.payload().len(),
                        ),
                    );
                }
                if !profile_matches || !sequence_matches {
                    continue;
                }
                let frame = CprFrame::try_from(&device_frame).map_err(|error| {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.ble.protocol.decode_error",
                        &format!(
                            "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} raw_error={error:?}",
                            device_frame.opcode(),
                            device_frame.payload().len(),
                        ),
                    );
                    format!("无法解码蓝牙 CPR 响应：{error:?}")
                })?;
                if expected.contains(&frame.frame_type()) {
                    return Ok(frame);
                }
                if frame.frame_type() == FrameType::Error {
                    return Err(device_error_message("蓝牙", &frame));
                }
                if expected_contains_log_response(expected) {
                    crate::diagnostic_log::event(
                        "DEBUG",
                        "telemetry.ble.protocol.matcher_reject",
                        &format!(
                            "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} matcher=opcode-mismatch expected={expected:?}",
                            frame.frame_type() as u8,
                            frame.payload().len(),
                        ),
                    );
                }
            }
            Err(broadcast::error::RecvError::Lagged(count)) => {
                crate::diagnostic_log::record(
                    "WARN",
                    "telemetry.ble.responses.lagged",
                    serde_json::json!({"dropped": count, "seq": seq, "profile_id": profile_id}),
                );
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                return Err("蓝牙响应通道已关闭".to_string());
            }
        }
    }
}

fn expected_contains_log_response(expected: &[FrameType]) -> bool {
    expected.iter().any(|frame_type| {
        matches!(
            frame_type,
            FrameType::LogDay
                | FrameType::StoredLog
                | FrameType::StoredLogDetail
                | FrameType::LogStorage
                | FrameType::LogModuleUsage
        )
    })
}

fn is_log_response_opcode(opcode: u8) -> bool {
    matches!(opcode, 0x33 | 0x35 | 0x37 | 0x39 | 0x3B | 0x7F)
}

fn device_error_message(transport: &str, frame: &CprFrame) -> String {
    frame.payload().first().map_or_else(
        || format!("设备返回{transport}错误帧"),
        |opcode| format!("设备返回{transport}错误帧：request_opcode=0x{opcode:02X}"),
    )
}

async fn emit_decoded_frame(
    app: &AppHandle,
    peripheral: &Peripheral,
    rx_characteristic: &Characteristic,
    write_type: WriteType,
    frame: &CprFrame,
) {
    let session_id = format!("ble:{}", peripheral.id());
    if matches!(
        frame.profile_id(),
        crate::cpr_protocol::INFUSION_PROFILE_ID | crate::cpr_protocol::INJECTION_PROFILE_ID
    ) {
        match frame.frame_type() {
            FrameType::LogEvent => {
                if let Ok(ack) = CprFrame::new_for_profile(
                    frame.profile_id(),
                    FrameType::LogAck,
                    frame.seq(),
                    &[],
                ) {
                    let _ = peripheral
                        .write(rx_characteristic, &ack.encode(), write_type)
                        .await;
                }
            }
            FrameType::SessionClosing => match SessionCloseReason::decode(frame.payload()) {
                Ok(reason) => {
                    if let Ok(ack) = CprFrame::new_for_profile(
                        frame.profile_id(),
                        FrameType::Ack,
                        frame.seq(),
                        &[],
                    ) {
                        let encoded = ack.encode();
                        let _ = timeout(
                            Duration::from_millis(250),
                            peripheral.write(rx_characteristic, &encoded, write_type),
                        )
                        .await;
                    }
                    let peripheral_id = peripheral.id().to_string();
                    let _ = emit_remote_closing(
                        app,
                        Some(&peripheral_id),
                        reason.event_reason(),
                        reason.message(),
                    );
                }
                Err(error) => {
                    let _ = emit_connection_state(
                        app,
                        "error",
                        None,
                        Some(&format!("无法解码设备关闭通知：{error:?}")),
                    );
                }
            },
            _ => {}
        }
        return;
    }
    match frame.frame_type() {
        FrameType::Status => match StatusPayload::decode(frame.payload()) {
            Ok(status) => {
                let _ = app.emit("ble-status", status_event(&session_id, status));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码状态帧：{error:?}")),
                );
            }
        },
        FrameType::StreamSample => match StreamSamplePayload::decode(frame.payload()) {
            Ok(sample) => {
                let _ = app.emit(
                    "ble-stream-sample",
                    stream_sample_event(&session_id, sample),
                );
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码实时数据帧：{error:?}")),
                );
            }
        },
        FrameType::Targets => match TargetsPayload::decode(frame.payload()) {
            Ok(targets) => {
                let _ = app.emit("ble-targets", targets_event(&session_id, targets));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码目标帧：{error:?}")),
                );
            }
        },
        FrameType::LogEvent => match LogEventPayload::decode(frame.payload()) {
            Ok(log) => {
                let _ = app.emit("ble-log-event", log_event(&session_id, log));
                if let Ok(ack) = CprFrame::new(FrameType::LogAck, frame.seq(), &[]) {
                    let _ = peripheral
                        .write(rx_characteristic, &ack.encode(), write_type)
                        .await;
                }
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码日志帧：{error:?}")),
                );
            }
        },
        FrameType::SessionClosing => match SessionCloseReason::decode(frame.payload()) {
            Ok(reason) => {
                if let Ok(ack) = CprFrame::new(FrameType::Ack, frame.seq(), &[]) {
                    let encoded = ack.encode();
                    let _ = timeout(
                        Duration::from_millis(250),
                        peripheral.write(rx_characteristic, &encoded, write_type),
                    )
                    .await;
                }
                let peripheral_id = peripheral.id().to_string();
                let _ = emit_remote_closing(
                    app,
                    Some(&peripheral_id),
                    reason.event_reason(),
                    reason.message(),
                );
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码设备关闭通知：{error:?}")),
                );
            }
        },
        _ => {}
    }
}

fn connected_dto_from_hello_ack(
    request: &BleConnectRequest,
    frame: &CprFrame,
) -> Result<BleConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err(format!("蓝牙握手收到意外响应：{:?}", frame.frame_type()));
    }

    let info = HelloAckPayload::decode(frame.profile_id(), frame.payload())
        .map_err(|_| "蓝牙握手设备信息无效".to_string())?;

    Ok(BleConnectedDto {
        peripheral_id: request.peripheral_id.clone(),
        alias: request.alias.clone(),
        advertised_name: request.advertised_name.clone(),
        protocol_version: crate::device_protocol::protocol_version_string(),
        profile_id: info.profile_id,
        firmware: info.firmware(),
        product_number: info.product_number(),
        model: info.model,
    })
}

fn status_event(session_id: &str, status: StatusPayload) -> BleStatusEvent {
    BleStatusEvent {
        session_id: session_id.to_string(),
        state: run_state_name(status.state),
        mode: cpr_mode_name(status.mode),
        runtime_seconds: status.runtime_seconds,
        battery_percent: status.battery_percent,
        fault_code: status.fault_code,
        charge_state: status.charge_state.as_str(),
    }
}

fn decode_status_snapshot(
    session_id: &str,
    response: &CprFrame,
) -> Result<Option<BleStatusEvent>, String> {
    // Profile 2 STATUS is decoded from the transport-neutral `device-frame`
    // event by the infusion module. Treating it as the CPR payload here makes
    // a successful trusted reconnect fail during bootstrap.
    if matches!(
        response.profile_id(),
        INFUSION_PROFILE_ID | crate::cpr_protocol::INJECTION_PROFILE_ID
    ) {
        return Ok(None);
    }
    let status = StatusPayload::decode(response.payload())
        .map_err(|error| format!("无法解码状态响应：{error:?}"))?;
    Ok(Some(status_event(session_id, status)))
}

fn battery_details(battery: BatteryPayload) -> BleBatteryDetails {
    BleBatteryDetails {
        state_of_health_percent: battery.state_of_health_percent,
        cycle_count: battery.cycle_count,
        remaining_capacity_mah: battery.remaining_capacity_mah,
        full_charge_capacity_mah: battery.full_charge_capacity_mah,
    }
}

fn stream_sample_event(session_id: &str, sample: StreamSamplePayload) -> BleStreamSampleEvent {
    BleStreamSampleEvent {
        session_id: session_id.to_string(),
        depth_mm: sample.depth_mm,
        rate_bpm: sample.rate_bpm,
        tidal_volume_ml: sample.tidal_volume_ml,
        etco2_mmhg: sample.etco2_mmhg,
        respiration_rate_bpm: sample.respiration_rate_bpm,
        spo2_percent: sample.spo2_percent,
        pulse_rate_bpm: sample.pulse_rate_bpm,
        flags: sample.flags,
    }
}

fn targets_event(session_id: &str, targets: TargetsPayload) -> BleTargetsEvent {
    BleTargetsEvent {
        session_id: session_id.to_string(),
        target_depth_mm: targets.target_depth_mm,
        target_rate_bpm: targets.target_rate_bpm,
        target_tidal_volume_ml: targets.target_tidal_volume_ml,
    }
}

fn log_event(session_id: &str, log: LogEventPayload) -> BleLogEvent {
    BleLogEvent {
        session_id: session_id.to_string(),
        level: log_level_name(log.level),
        module: log.module_label().to_string(),
        event_name: log.event_label().to_string(),
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary: log.summary(),
        alarm_lifecycle: AlarmLifecycle::Transient,
    }
}

fn historical_log(
    profile_id: u16,
    date_yyyymmdd: u32,
    record_index: u32,
    log: StoredLogPayload,
) -> HistoricalLogDto {
    HistoricalLogDto {
        date_yyyymmdd: log.date_yyyymmdd.unwrap_or(date_yyyymmdd),
        record_index,
        timestamp_sec: log.timestamp_sec,
        level: log.level.as_str(),
        module: log.module_label_for_profile(profile_id).to_string(),
        event_name: if profile_id == CPR_PROFILE_ID {
            log.summary()
                .split_whitespace()
                .next()
                .unwrap_or("记录损坏")
                .to_string()
        } else {
            log.event_label_for_profile(profile_id).to_string()
        },
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary: log.summary_for_profile(profile_id),
        injection: log.injection.map(Into::into),
    }
}

fn history_matches(record: &HistoricalLogDto, filters: &HistoryFiltersDto) -> bool {
    if !crate::history_date::matches(record.date_yyyymmdd, &filters.start_date, &filters.end_date)
        || (!filters.level.is_empty() && filters.level != "all" && record.level != filters.level)
        || filters
            .module_id
            .is_some_and(|module| (record.code >> 8) as u8 != module)
        || filters.event_code.is_some_and(|code| record.code != code)
    {
        return false;
    }
    true
}

fn run_state_name(state: DeviceRunState) -> &'static str {
    match state {
        DeviceRunState::Idle => "idle",
        DeviceRunState::Running => "running",
        DeviceRunState::Paused => "paused",
        DeviceRunState::Fault => "fault",
    }
}

fn cpr_mode_name(mode: CprMode) -> &'static str {
    match mode {
        CprMode::Unknown => "unknown",
        CprMode::ContinuousCompression => "continuousCompression",
        CprMode::ContinuousVentilation => "continuousVentilation",
        CprMode::Cpr15_2 => "15:2",
        CprMode::Cpr30_2 => "30:2",
        CprMode::Cpr50_2 => "50:2",
        CprMode::Ccv => "ccv",
        CprMode::Child => "child",
    }
}

fn log_level_name(level: LogLevel) -> &'static str {
    match level {
        LogLevel::Info => "INFO",
        LogLevel::Warn => "WARN",
        LogLevel::Error => "ERROR",
        LogLevel::Debug => "DEBUG",
    }
}

#[cfg(test)]
fn allowed_device_name(name: &str) -> bool {
    configured_advertising_name(name).is_some()
}

fn preferred_advertising_name<'a>(
    advertisement_name: Option<&'a str>,
    local_name: Option<&'a str>,
) -> Option<&'a str> {
    advertisement_name.or(local_name)
}

fn configured_advertising_name(observed_name: &str) -> Option<&str> {
    let observed_name = observed_name.trim();
    if DEVICE_NAME_PREFIXES
        .iter()
        .any(|prefix| observed_name.starts_with(prefix))
    {
        return Some(observed_name);
    }

    let (_, advertised_name) = observed_name.rsplit_once(" [")?;
    let advertised_name = advertised_name.strip_suffix(']')?;
    DEVICE_NAME_PREFIXES
        .iter()
        .any(|prefix| advertised_name.starts_with(prefix))
        .then_some(advertised_name)
}

fn parse_uuid(raw: &str) -> Result<Uuid, String> {
    Uuid::parse_str(raw).map_err(|error| format!("蓝牙 UUID 配置无效：{error}"))
}

fn emit_connection_state(
    app: &AppHandle,
    state: &'static str,
    peripheral_id: Option<&str>,
    message: Option<&str>,
) -> Result<(), String> {
    app.emit(
        "ble-connection-state",
        BleConnectionStateEvent {
            state,
            peripheral_id: peripheral_id.map(str::to_string),
            message: message.map(str::to_string),
            reason: None,
        },
    )
    .map_err(|error| format!("无法发送蓝牙连接事件：{error}"))
}

fn log_ble_connect_failure(peripheral_id: &str, stage: &str, raw_error: &str) {
    crate::diagnostic_log::event(
        "ERROR",
        "telemetry.ble.connect.failed",
        &format!("peripheral_id={peripheral_id} stage={stage:?} raw_error={raw_error:?}"),
    );
}

fn emit_remote_closing(
    app: &AppHandle,
    peripheral_id: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "ble-connection-state",
        BleConnectionStateEvent {
            state: "closing",
            peripheral_id: peripheral_id.map(str::to_string),
            message: Some(message.to_string()),
            reason: Some(reason),
        },
    )
    .map_err(|error| format!("无法发送蓝牙关闭事件：{error}"))
}

async fn clear_connection_if_current(
    inner: &Arc<Mutex<DesktopBleInner>>,
    peripheral_id: &str,
    generation: u64,
) -> bool {
    let mut inner = inner.lock().await;
    if inner.generation != generation || inner.peripheral_id.as_deref() != Some(peripheral_id) {
        return false;
    }

    inner.peripheral = None;
    inner.peripheral_id = None;
    inner.notify_characteristic = None;
    inner.rx_characteristic = None;
    inner.rx_write_type = None;
    inner.notify_task = None;
    inner.generation = next_generation(inner.generation);
    true
}

async fn disconnect_peripheral_bounded(peripheral: &Peripheral) {
    let _ = disconnect_peripheral_confirmed(peripheral).await;
}

async fn disconnect_peripheral_confirmed(peripheral: &Peripheral) -> Result<(), String> {
    match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.is_connected()).await {
        Ok(Ok(true)) => match timeout(LINK_DISCONNECT_TIMEOUT, peripheral.disconnect()).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return Err(format!("无法断开蓝牙设备：{error}")),
            Err(_) => return Err("断开蓝牙设备超时".to_string()),
        },
        Ok(Ok(false)) => return Ok(()),
        Ok(Err(error)) => return Err(format!("无法确认蓝牙设备连接状态：{error}")),
        Err(_) => return Err("确认蓝牙设备连接状态超时".to_string()),
    }

    let deadline = Instant::now() + LINK_DISCONNECT_TIMEOUT;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("蓝牙断开请求已返回，但物理连接仍未释放".to_string());
        }
        let probe_timeout = remaining.min(Duration::from_millis(250));
        match timeout(probe_timeout, peripheral.is_connected()).await {
            Ok(Ok(false)) => return Ok(()),
            Ok(Ok(true)) | Err(_) => {}
            Ok(Err(error)) => return Err(format!("无法确认蓝牙设备已经断开：{error}")),
        }
        match disconnect_confirmation_decision(true, Instant::now() >= deadline) {
            DisconnectConfirmationDecision::Confirmed => return Ok(()),
            DisconnectConfirmationDecision::TimedOut => {
                return Err("蓝牙断开请求已返回，但物理连接仍未释放".to_string());
            }
            DisconnectConfirmationDecision::Wait => {
                sleep(
                    LINK_DISCONNECT_POLL_INTERVAL
                        .min(deadline.saturating_duration_since(Instant::now())),
                )
                .await;
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DisconnectConfirmationDecision {
    Confirmed,
    Wait,
    TimedOut,
}

fn disconnect_confirmation_decision(
    is_connected: bool,
    deadline_reached: bool,
) -> DisconnectConfirmationDecision {
    if !is_connected {
        DisconnectConfirmationDecision::Confirmed
    } else if deadline_reached {
        DisconnectConfirmationDecision::TimedOut
    } else {
        DisconnectConfirmationDecision::Wait
    }
}

fn next_generation(current: u64) -> u64 {
    let next = current.wrapping_add(1);
    if next == 0 { 1 } else { next }
}

fn profile_id_for_advertised_name(advertised_name: &str) -> u16 {
    crate::device_protocol::profile_id_for_device_name(advertised_name)
}

#[cfg(test)]
mod tests {

    use futures::executor::block_on;

    use super::*;

    #[test]
    fn profile_two_status_is_routed_through_device_frame() {
        let frame = CprFrame::new_for_profile(
            INFUSION_PROFILE_ID,
            FrameType::Status,
            4,
            &[0, 0, 0, 0, 0, 0, 0x38, 0x31, 0, 0, 0],
        )
        .unwrap();

        assert!(
            decode_status_snapshot("ble:device-1", &frame)
                .unwrap()
                .is_none()
        );
    }

    /// 固件 `WDG_LOG_QUERY_GRACE_MS = 3000`：日志查询走 Task_Log 委托并访问日志存储，
    /// 允许跑到 3 s。客户端超时必须比它长，否则设备还在正常应答就被判成读取失败。
    #[test]
    fn log_queries_outlast_the_firmware_watchdog_grace() {
        const FIRMWARE_LOG_QUERY_GRACE: Duration = Duration::from_secs(3);
        const LOG_QUERY_RETRY_WINDOW: Duration =
            Duration::from_secs(LOG_QUERY_TIMEOUT.as_secs() * (LOG_QUERY_RETRIES as u64 + 1));

        assert!(LOG_QUERY_TIMEOUT > FIRMWARE_LOG_QUERY_GRACE);
        assert!(RESPONSE_TIMEOUT < LOG_QUERY_TIMEOUT);
        assert!(DEVICE_FRAME_HEALTH_CHECK_INTERVAL > LOG_QUERY_RETRY_WINDOW);
    }

    #[test]
    fn log_query_device_errors_finish_without_waiting_for_timeout() {
        for rejected in [FrameType::LogDayRequest, FrameType::LogStorageRequest] {
            let error = block_on(async {
                let (responses, _) = broadcast::channel(2);
                let mut receiver = responses.subscribe();
                responses
                    .send(
                        CprFrame::new_for_profile(
                            INFUSION_PROFILE_ID,
                            FrameType::Error,
                            7,
                            &[rejected as u8],
                        )
                        .unwrap()
                        .to_device_frame(),
                    )
                    .unwrap();
                wait_for_response(
                    &mut receiver,
                    INFUSION_PROFILE_ID,
                    7,
                    &[FrameType::LogDay, FrameType::LogStorage],
                )
                .await
                .unwrap_err()
            });

            assert!(error.contains(&format!("request_opcode=0x{:02X}", rejected as u8)));
        }
    }

    #[test]
    fn log_query_ignores_same_sequence_wrong_opcode_then_accepts_expected_response() {
        let response = block_on(async {
            let (responses, _) = broadcast::channel(3);
            let mut receiver = responses.subscribe();
            responses
                .send(
                    CprFrame::new_for_profile(INFUSION_PROFILE_ID, FrameType::LogDay, 9, &[])
                        .unwrap()
                        .to_device_frame(),
                )
                .unwrap();
            responses
                .send(
                    CprFrame::new_for_profile(
                        INFUSION_PROFILE_ID,
                        FrameType::LogStorage,
                        9,
                        &[0; 17],
                    )
                    .unwrap()
                    .to_device_frame(),
                )
                .unwrap();
            wait_for_response(
                &mut receiver,
                INFUSION_PROFILE_ID,
                9,
                &[FrameType::LogStorage],
            )
            .await
            .unwrap()
        });

        assert_eq!(response.frame_type(), FrameType::LogStorage);
        assert_eq!(response.payload().len(), 17);
    }

    #[test]
    fn disconnect_confirmation_waits_while_the_link_is_still_converging() {
        assert_eq!(
            disconnect_confirmation_decision(true, false),
            DisconnectConfirmationDecision::Wait
        );
    }

    #[test]
    fn disconnect_confirmation_times_out_only_after_the_deadline() {
        assert_eq!(
            disconnect_confirmation_decision(true, true),
            DisconnectConfirmationDecision::TimedOut
        );
    }

    #[test]
    fn only_an_explicit_wrong_pin_invalidates_stored_trust() {
        let wrong_pin = decode_authentication_result(&[1]).unwrap_err();
        let locked = decode_authentication_result(&[2]).unwrap_err();
        let pairing_required = decode_authentication_result(&[3]).unwrap_err();
        let invalid_response = decode_authentication_result(&[]).unwrap_err();
        let transport = BleAuthenticationError::Transport("等待蓝牙响应超时".to_string());

        assert!(wrong_pin.invalidates_stored_pin());
        assert!(!locked.invalidates_stored_pin());
        assert!(!pairing_required.invalidates_stored_pin());
        assert!(!invalid_response.invalidates_stored_pin());
        assert!(!transport.invalidates_stored_pin());
    }

    #[test]
    fn history_filters_apply_to_the_full_device_record_shape() {
        let record = HistoricalLogDto {
            date_yyyymmdd: 20260822,
            record_index: 7,
            timestamp_sec: 1_787_354_000,
            level: "ERROR",
            module: "系统".to_string(),
            event_name: "看门狗复位".to_string(),
            code: 0x0604,
            arg0: 1,
            arg1: 2,
            summary: "系统发生看门狗复位".to_string(),
            injection: None,
        };
        let filters = HistoryFiltersDto {
            start_date: "2026-08-01".to_string(),
            end_date: "2026-08-31".to_string(),
            level: "ERROR".to_string(),
            module_id: Some(6),
            event_code: Some(0x0604),
        };

        assert!(history_matches(&record, &filters));
        assert!(!history_matches(
            &record,
            &HistoryFiltersDto {
                module_id: Some(5),
                ..filters
            }
        ));
    }

    #[test]
    fn history_filters_reject_values_outside_the_firmware_catalog() {
        assert!(validate_history_filters(CPR_PROFILE_ID, &HistoryFiltersDto::default()).is_ok());
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(8),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(5),
                    event_code: Some(0x0602),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    event_code: Some(0xFFFF),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    start_date: "2026-09-01".to_string(),
                    end_date: "2026-08-01".to_string(),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(!valid_history_date("2023-12-31"));
        assert!(!valid_history_date("2026-13-01"));
        assert!(valid_history_date("2026-08-22"));
    }

    #[test]
    fn profile_two_history_filters_accept_only_infusion_catalog_over_ble() {
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(1),
                    event_code: Some(0x010A),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_ok()
        );
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(2),
                    event_code: Some(0x0214),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_ok()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(2),
                    event_code: Some(0x0213),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn newer_history_request_cancels_older_generations() {
        let session = DesktopBleSession::default();

        session.begin_history_request(8);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(7);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(9);
        assert!(!session.history_request_is_current(8));
        assert!(session.history_request_is_current(9));
    }

    #[test]
    fn allowed_device_name_matches_supported_product_names() {
        assert!(allowed_device_name("通盛易达-心肺复苏机"));
        assert!(allowed_device_name("TSYD-CPR-001"));
        assert!(allowed_device_name("TS-3003E20260001"));
    }

    #[test]
    fn scan_prefers_current_advertisement_name_over_cached_local_name() {
        assert_eq!(
            preferred_advertising_name(Some("TS-3003E"), Some("TS-3002")),
            Some("TS-3003E")
        );
    }

    #[test]
    fn allowed_device_name_matches_corebluetooth_cached_name_wrapper() {
        assert_eq!(
            configured_advertising_name("BL602-BLE-DEV [TS-3003E20260001]"),
            Some("TS-3003E20260001")
        );
    }

    #[test]
    fn allowed_device_name_rejects_bare_module_name() {
        assert!(!allowed_device_name("BL602-BLE-DEV"));
    }

    #[test]
    fn allowed_device_name_rejects_malformed_cached_wrapper() {
        assert!(!allowed_device_name(
            "BL602-BLE-DEV [TS-3003E20260001] trailing"
        ));
    }

    #[test]
    fn allowed_device_name_matches_product_series_namespace() {
        assert!(allowed_device_name("TS-3003E20260001"));
        assert!(allowed_device_name("TSYD-INFUSION-A01"));
        assert!(allowed_device_name("TSYD-WARMING-B03"));
    }

    #[test]
    fn allowed_device_name_rejects_unrelated_names() {
        assert!(!allowed_device_name("CPR"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn scan_advertisement_id_accepts_device_updates_from_current_scan() {
        let id = Uuid::nil().into();
        let event = CentralEvent::DeviceUpdated(id);

        assert!(scan_advertisement_id(&event).is_some());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn scan_advertisement_id_rejects_connection_cache_events() {
        let id = Uuid::nil().into();
        let event = CentralEvent::DeviceConnected(id);

        assert!(scan_advertisement_id(&event).is_none());
    }

    #[test]
    fn pairing_pin_requires_exactly_six_ascii_digits() {
        assert_eq!(validate_pairing_pin("123456"), Ok(()));
        assert!(validate_pairing_pin("12345").is_err());
        assert!(validate_pairing_pin("1234567").is_err());
        assert!(validate_pairing_pin("12345a").is_err());
        assert!(validate_pairing_pin("１２３４５６").is_err());
    }

    #[test]
    fn provided_pairing_pin_is_used_without_credential_store_access() {
        let request = BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: Some("123456".to_string()),
            remember_trust: true,
            telemetry_session: true,
        };

        let (pin, source) = block_on(resolve_pairing_pin(&request, false)).unwrap();

        assert_eq!(pin.as_str(), "123456");
        assert_eq!(source, PairingPinSource::Provided);
    }

    #[test]
    fn missing_pairing_pin_requires_first_time_pairing() {
        let request = BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: None,
            remember_trust: true,
            telemetry_session: true,
        };

        let error = block_on(resolve_pairing_pin(&request, false)).unwrap_err();

        assert!(error.starts_with("PAIRING_PIN_REQUIRED:"));
    }

    fn connect_request(remember_trust: bool) -> BleConnectRequest {
        BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: None,
            remember_trust,
            telemetry_session: true,
        }
    }

    fn trusted_record() -> TrustedDeviceRecord {
        TrustedDeviceRecord {
            peripheral_id: "device-1".to_string(),
            advertised_name: "TS-3003E".to_string(),
            alias: "急诊室设备".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            trusted: true,
        }
    }

    #[test]
    fn bluetooth_pairing_reuses_the_stored_trusted_credential() {
        assert!(may_reuse_stored_trust(
            &connect_request(true),
            &[trusted_record()]
        ));
    }

    #[test]
    fn wifi_provisioning_never_reuses_the_bluetooth_trusted_credential() {
        assert!(!may_reuse_stored_trust(
            &connect_request(false),
            &[trusted_record()]
        ));
        let error = block_on(resolve_pairing_pin(&connect_request(false), false)).unwrap_err();
        assert!(error.starts_with("PAIRING_PIN_REQUIRED:"));
    }

    #[test]
    fn a_request_without_the_flag_does_not_store_trust() {
        let request: BleConnectRequest = serde_json::from_str(
            r#"{"peripheralId":"device-1","alias":"a","advertisedName":"TS-3003E","lastConnectedAt":"2026-07-24T12:00:00Z"}"#,
        )
        .unwrap();
        assert!(!request.remember_trust);
        assert!(request.telemetry_session);
    }

    #[test]
    fn wifi_scan_payload_decodes_compact_entries() {
        let mut payload = vec![0u8; 53];
        let entries = [
            2, 4, 0xD8, 6, 5, b'T', b'e', b's', b't', 3, 0xBA, 11, 0, b'L', b'a', b'b',
        ];
        payload[..entries.len()].copy_from_slice(&entries);

        let networks = parse_wifi_scan_payload(&payload).unwrap();
        assert_eq!(networks.len(), 2);
        assert_eq!(networks[0].ssid, "Test");
        assert_eq!(networks[0].rssi, -40);
        assert_eq!(networks[0].channel, 6);
        assert_eq!(networks[1].ssid, "Lab");
        assert_eq!(networks[1].security, 0);
    }

    #[test]
    fn wifi_credentials_reject_at_control_bytes() {
        assert!(validate_wifi_credentials(b"Office", b"secret").is_ok());
        assert!(validate_wifi_credentials(b"Office\tGuest", b"secret").is_err());
        assert!(validate_wifi_credentials(b"Office", b"sec\0ret").is_err());
    }

    #[test]
    fn wifi_provision_result_requires_real_ipv4_and_port() {
        assert_eq!(
            parse_wifi_provision_result(&[0, 0, 0, 192, 168, 1, 42, 0xA0, 0x46]),
            Ok(BleWifiProvisionResultDto {
                host: "192.168.1.42".to_string(),
                port: 18080,
            })
        );
        assert!(parse_wifi_provision_result(&[0, 0, 0, 0, 0, 0, 0, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[0, 0, 0, 127, 0, 0, 1, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[0, 0, 0, 224, 0, 0, 1, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[1, 6, 1, 0, 0, 0, 0, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[2, 0, 0, 192, 168, 1, 42, 0xA0, 0x46]).is_err());
    }

    #[test]
    fn wifi_provision_result_explains_missing_target_network() {
        let error = parse_wifi_provision_result(&[1, 69, 0, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(69));
    }

    #[test]
    fn onboarding_preserves_missing_target_network_from_ble_result() {
        let error = BleWifiProvisionError::DeviceReported(69).into_onboarding_error();

        assert_eq!(error.code, WifiOnboardingErrorCode::TargetWifiNotFound);
    }

    #[test]
    fn wifi_provision_result_explains_association_failure() {
        let error = parse_wifi_provision_result(&[1, 66, 0, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(66));
    }

    #[test]
    fn wifi_provision_result_hides_unknown_raw_error_code() {
        let error = parse_wifi_provision_result(&[1, 0xEF, 0xBE, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(0xBEEF));
    }

    #[test]
    fn wifi_credential_chunk_fits_one_ble_transparent_write() {
        let payload = [0; WIFI_CREDENTIAL_CHUNK_LEN + 1];
        let frame = CprFrame::new(FrameType::WifiProvisionChunk, 1, &payload).unwrap();

        let encoded = encode_ble_write(&frame.to_device_frame()).unwrap();

        assert_eq!(encoded.len(), BLE_TRANSPARENT_WRITE_MAX_LEN);
    }

    #[test]
    fn encode_ble_write_rejects_frame_requiring_transport_fragmentation() {
        let payload = [0; BLE_TRANSPARENT_WRITE_MAX_LEN - MIN_FRAME_LEN + 1];
        let frame = CprFrame::new(FrameType::WifiProvisionChunk, 1, &payload).unwrap();

        let error = encode_ble_write(&frame.to_device_frame()).unwrap_err();

        assert!(error.contains("超过单次透明传输上限"));
    }

    #[test]
    fn clear_connection_if_current_clears_matching_generation() {
        let inner = test_inner(Some("peripheral-1"), 7);

        let cleared = block_on(clear_connection_if_current(&inner, "peripheral-1", 7));
        let (peripheral_id, generation) = block_on(async {
            let inner = inner.lock().await;
            (inner.peripheral_id.clone(), inner.generation)
        });

        assert!(cleared);
        assert_eq!(peripheral_id, None);
        assert_ne!(generation, 7);
    }

    #[test]
    fn clear_connection_if_current_keeps_stale_generation() {
        let inner = test_inner(Some("peripheral-1"), 7);

        let cleared = block_on(clear_connection_if_current(&inner, "peripheral-1", 6));
        let peripheral_id = block_on(async { inner.lock().await.peripheral_id.clone() });

        assert!(!cleared);
        assert_eq!(peripheral_id.as_deref(), Some("peripheral-1"));
    }

    fn test_inner(peripheral_id: Option<&str>, generation: u64) -> Arc<Mutex<DesktopBleInner>> {
        Arc::new(Mutex::new(DesktopBleInner {
            manager: None,
            adapter: None,
            peripheral: None,
            peripheral_id: peripheral_id.map(str::to_string),
            notify_characteristic: None,
            rx_characteristic: None,
            rx_write_type: None,
            notify_task: None,
            next_seq: 1,
            profile_id: CPR_PROFILE_ID,
            generation,
            app: None,
        }))
    }
}
