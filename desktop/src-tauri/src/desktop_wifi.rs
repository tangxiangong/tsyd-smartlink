use std::{
    collections::{HashMap, HashSet},
    io::{self, ErrorKind},
    net::{Ipv4Addr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use futures::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, tcp::OwnedWriteHalf},
    sync::{Mutex, Notify, broadcast},
    time::timeout,
};
use zeroize::{Zeroize, Zeroizing};

use crate::{
    cpr_protocol::{
        AlarmLifecycle, BatteryPayload, CPR_PROFILE_ID, CprFrame, CprMode, DeviceRunState,
        FrameType, HelloAckPayload, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, InjectionLogDetail,
        InjectionLogDetailDto, LogDayPayload, LogEventPayload, LogLevel, LogModuleUsagePayload,
        LogStoragePayload, SUPPORTED_LOG_EVENT_CODES, SessionCloseReason, StatusPayload,
        StoredLogPayload, StreamSamplePayload, TargetsPayload, UsageTimeDetails, UsageTimePage,
    },
    device_protocol::{DeviceFrame, DeviceFrameEvent},
    network_interfaces::Ipv4Interface,
    trusted_wifi_devices::TrustedWifiDeviceRecord,
    wifi_envelope::{WifiEnvelopeParser, encode_wifi_envelope},
};

const TCP_CONNECT_TIMEOUT_MS: u64 = 3_000;
const TCP_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// 日志查询期间设备可能暂时不输出 TCP 数据；该周期只记录静默健康事件，不关闭 socket。
/// TCP EOF、读错误和写错误都会终止会话。
const DEVICE_READ_HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(12);
const RESPONSE_TIMEOUT_MS: u64 = 1_500;
/// 日志查询要走 Task_Log 委托并访问日志存储，固件自己按 `WDG_LOG_QUERY_GRACE_MS`
/// （3 s）放宽看门狗，因此这类请求不能用通用超时，否则设备还在正常应答就被判失败。
const LOG_QUERY_TIMEOUT_MS: u64 = 4_000;
const HISTORY_LOG_LIMIT_MAX: usize = 200;
const HISTORY_SCAN_BATCH_MAX: u32 = 50;
const REQUEST_SEQ_MIN: u8 = 0x01;
const REQUEST_SEQ_MAX: u8 = 0x7F;
// 扫描也需要等待首次地址解析及 TCP 重传，建连预算与直接连接保持一致。
const TRUSTED_PROBE_CONNECT_TIMEOUT_MS: u64 = TCP_CONNECT_TIMEOUT_MS;
const TRUSTED_PROBE_RESPONSE_TIMEOUT_MS: u64 = 700;
const LAN_PROBE_HELLO_ATTEMPTS: usize = 3;
const TRUSTED_PROBE_CONCURRENCY: usize = 32;
const DEVICE_TCP_PORT: u16 = 18_080;
const PAIRING_PIN_LEN: usize = 6;
const PAIRING_PIN_REQUIRED_PREFIX: &str = "PAIRING_PIN_REQUIRED:";

fn take_request_seq(next_seq: &mut u8) -> u8 {
    let seq = (*next_seq).clamp(REQUEST_SEQ_MIN, REQUEST_SEQ_MAX);
    *next_seq = if seq == REQUEST_SEQ_MAX {
        REQUEST_SEQ_MIN
    } else {
        seq + 1
    };
    seq
}

/// Returns the exact endpoint saved when the user paired this Wi-Fi device.
///
/// Unnumbered devices cannot be rediscovered by identity after DHCP moves them,
/// but the saved endpoint is still the first tier used by trusted reconnect.
/// Presence must probe that same tier so the UI does not disable a reconnect
/// path that the backend can use.
fn trusted_presence_saved_endpoint(record: &TrustedWifiDeviceRecord) -> Option<SocketAddr> {
    record.endpoint.parse().ok()
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectRequest {
    host: String,
    port: u16,
    pairing_pin: Option<String>,
    #[serde(default)]
    profile_id: Option<u16>,
}

impl Drop for WifiConnectRequest {
    fn drop(&mut self) {
        if let Some(pairing_pin) = self.pairing_pin.as_mut() {
            pairing_pin.zeroize();
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectedDto {
    endpoint: String,
    protocol_version: String,
    profile_id: u16,
    firmware: String,
    product_number: Option<String>,
    model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanWifiDeviceDto {
    device_id: String,
    advertised_name: String,
    endpoint: String,
    product_number: Option<String>,
    firmware: String,
    profile_id: u16,
    trusted: bool,
    alias: Option<String>,
    model: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WifiConnectionStateEvent {
    state: &'static str,
    endpoint: Option<String>,
    message: Option<String>,
    reason: Option<&'static str>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryStatusEvent {
    session_id: String,
    state: &'static str,
    mode: &'static str,
    runtime_seconds: u32,
    battery_percent: Option<u8>,
    fault_code: u16,
    charge_state: &'static str,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryBatteryDetails {
    state_of_health_percent: Option<u8>,
    cycle_count: Option<u16>,
    remaining_capacity_mah: Option<u16>,
    full_charge_capacity_mah: Option<u16>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryStreamSampleEvent {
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

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryTargetsEvent {
    session_id: String,
    target_depth_mm: Option<f32>,
    target_rate_bpm: Option<f32>,
    target_tidal_volume_ml: Option<u16>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryLogEvent {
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

pub(crate) fn log_storage_dto(
    storage: LogStoragePayload,
    usage: LogModuleUsagePayload,
) -> LogStorageDto {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiSessionRequest {
    endpoint: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiHistoryRequest {
    endpoint: String,
    limit: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursorDto {
    pub(crate) day_index: u16,
    pub(crate) record_offset: u32,
    pub(crate) date_yyyymmdd: Option<u32>,
    pub(crate) snapshot_record_count: Option<u32>,
    pub(crate) before_date_yyyymmdd: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFiltersDto {
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) level: String,
    pub(crate) module_id: Option<u8>,
    pub(crate) event_code: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiHistoryPageRequest {
    pub(crate) endpoint: String,
    pub(crate) request_id: u64,
    pub(crate) cursor: Option<HistoryCursorDto>,
    pub(crate) page_size: usize,
    pub(crate) scan_size: u32,
    #[serde(default)]
    pub(crate) count_only: bool,
    #[serde(default)]
    pub(crate) skip_records: u32,
    #[serde(default)]
    pub(crate) filters: HistoryFiltersDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPageDto {
    pub(crate) records: Vec<HistoricalLogDto>,
    pub(crate) next_cursor: Option<HistoryCursorDto>,
    pub(crate) scanned_records: u32,
    pub(crate) counted_records: Option<u32>,
}

pub(crate) fn validate_history_filters(
    profile_id: u16,
    filters: &HistoryFiltersDto,
) -> Result<(), String> {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiTrustedConnectRequest {
    device_id: String,
}

pub struct DesktopWifiState {
    sessions: Mutex<HashMap<String, Arc<DesktopWifiSession>>>,
    lifecycle: Mutex<()>,
}

impl Default for DesktopWifiState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            lifecycle: Mutex::new(()),
        }
    }
}

impl DesktopWifiState {
    async fn session_endpoints(&self) -> HashSet<String> {
        let sessions: Vec<_> = self
            .sessions
            .lock()
            .await
            .iter()
            .map(|(endpoint, session)| (endpoint.clone(), session.clone()))
            .collect();
        let mut active = HashSet::new();
        let mut stale = Vec::new();
        for (endpoint, session) in sessions {
            if session.inner.lock().await.endpoint.is_some() {
                active.insert(endpoint);
            } else {
                stale.push((endpoint, session));
            }
        }
        if !stale.is_empty() {
            let mut sessions = self.sessions.lock().await;
            for (endpoint, stale_session) in stale {
                if sessions
                    .get(&endpoint)
                    .is_some_and(|current| Arc::ptr_eq(current, &stale_session))
                {
                    sessions.remove(&endpoint);
                }
            }
        }
        active
    }

    async fn connect(
        &self,
        app: AppHandle,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let endpoint = endpoint(&request)?;
        let pairing_pin = request
            .pairing_pin
            .as_deref()
            .filter(|pin| !pin.is_empty())
            .ok_or_else(|| pairing_pin_required("首次连接需要输入设备 PIN"))?;
        validate_pairing_pin(pairing_pin)?;
        let previous = self.sessions.lock().await.get(&endpoint).cloned();
        if let Some(previous) = previous {
            previous.disconnect(app.clone()).await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&endpoint)
                .is_some_and(|current| Arc::ptr_eq(current, &previous))
            {
                sessions.remove(&endpoint);
            }
        }

        let session = Arc::new(DesktopWifiSession::default());
        let connected = match session.connect(app, request).await {
            Ok(connected) => connected,
            Err(error) => {
                // The session is not inserted into `sessions` until the handshake
                // succeeds, so it must tear down its reader task and socket here.
                let _ = session.disconnect_inner().await;
                return Err(error);
            }
        };
        self.sessions.lock().await.insert(endpoint, session);
        Ok(connected)
    }

    async fn connect_trusted(
        &self,
        app: AppHandle,
        request: WifiTrustedConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let record =
            crate::trusted_wifi_device_store(&app)?.find_trusted(request.device_id.trim())?;
        let pairing_pin = crate::trusted_wifi_credentials::load_pairing_pin(&record.device_id)
            .await
            .map_err(|error| pairing_pin_required(format!("无法读取加密凭据：{error}")))?
            .ok_or_else(|| pairing_pin_required("此 App 尚未保存该设备的 WiFi PIN"))?;
        validate_pairing_pin(pairing_pin.as_str()).map_err(pairing_pin_required)?;
        emit_connection_state(&app, "connecting", Some(&record.endpoint), None)?;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.trusted.reconnect.started",
            &format!(
                "device_id={} saved_endpoint={}",
                record.device_id, record.endpoint
            ),
        );

        let previous = self.sessions.lock().await.get(&record.endpoint).cloned();
        if let Some(previous) = previous {
            previous.disconnect(app.clone()).await?;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(&record.endpoint)
                .is_some_and(|current| Arc::ptr_eq(current, &previous))
            {
                sessions.remove(&record.endpoint);
            }
        }

        let (endpoint, stream, connected) =
            match discover_trusted_device(&record, pairing_pin.as_str()).await {
                Ok(discovered) => discovered,
                Err(error) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.trusted.reconnect.failed",
                        &format!("device_id={} reason={error:?}", record.device_id),
                    );
                    let error = if error.starts_with("WIFI_PAIRING_INVALID:") {
                        let _ =
                            crate::trusted_wifi_credentials::delete_pairing_pin(&record.device_id)
                                .await;
                        pairing_pin_required("保存的 WiFi PIN 已失效，请重新输入")
                    } else if error.starts_with("WIFI_PAIRING_LOCKED:") {
                        "WiFi 配对失败次数过多，请 30 秒后重试".to_string()
                    } else {
                        error
                    };
                    let _ =
                        emit_connection_state(&app, "error", Some(&record.endpoint), Some(&error));
                    return Err(error);
                }
            };

        let session = Arc::new(DesktopWifiSession::default());
        if let Err(error) = session
            .adopt_connected_stream(
                app.clone(),
                endpoint.clone(),
                stream,
                REQUEST_SEQ_MIN + 2,
                connected.profile_id,
            )
            .await
        {
            let _ = session.disconnect_inner().await;
            return Err(error);
        }
        self.sessions.lock().await.insert(endpoint.clone(), session);
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.trusted.reconnect.succeeded",
            &format!("device_id={} endpoint={endpoint}", record.device_id),
        );
        Ok(connected)
    }

    pub(crate) async fn disconnect(&self, app: AppHandle, endpoint: &str) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        let session = self.sessions.lock().await.get(endpoint).cloned();
        if let Some(session) = session {
            let result = session.disconnect(app).await;
            let mut sessions = self.sessions.lock().await;
            if sessions
                .get(endpoint)
                .is_some_and(|current| Arc::ptr_eq(current, &session))
            {
                sessions.remove(endpoint);
            }
            result?;
        }
        Ok(())
    }

    async fn write_command(&self, endpoint: &str, frame_type: FrameType) -> Result<(), String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        let mut responses = session.responses.subscribe();
        let frame = session.write_command(frame_type).await?;
        let _ = wait_for_response(
            &mut responses,
            frame.profile_id(),
            frame.seq(),
            &[FrameType::Ack],
        )
        .await?;
        Ok(())
    }

    async fn get_status(&self, endpoint: &str) -> Result<Option<TelemetryStatusEvent>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.get_status(endpoint).await
    }

    async fn get_battery(&self, endpoint: &str) -> Result<TelemetryBatteryDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.get_battery().await
    }

    async fn get_usage_time(&self, endpoint: &str) -> Result<UsageTimeDetails, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "设备会话不存在".to_string())?;
        session.get_usage_time().await
    }

    async fn load_history(
        &self,
        endpoint: &str,
        limit: usize,
    ) -> Result<Vec<HistoricalLogDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.load_history(limit).await
    }

    async fn load_history_page(
        &self,
        request: WifiHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(&request.endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备未连接".to_string())?;
        session.begin_history_request(request.request_id);
        session.load_history_page(request).await
    }

    async fn load_log_storage(&self, endpoint: &str) -> Result<LogStorageDto, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.load_log_storage().await
    }
}

struct DesktopWifiSession {
    inner: Arc<Mutex<DesktopWifiInner>>,
    responses: broadcast::Sender<DeviceFrame>,
    operation: Mutex<()>,
    history_request_id: AtomicU64,
}

// A write failure is terminal even when the peer never closes its read half.
// Notify retains a permit if the failure happens while the reader handles a frame.
struct WifiWriter {
    stream: Mutex<OwnedWriteHalf>,
    failed: Notify,
}

impl WifiWriter {
    fn new(stream: OwnedWriteHalf) -> Self {
        Self {
            stream: Mutex::new(stream),
            failed: Notify::new(),
        }
    }
}

async fn read_or_write_failure<R: AsyncRead + Unpin>(
    reader: &mut R,
    writer: &WifiWriter,
    buf: &mut [u8],
) -> io::Result<usize> {
    match futures::future::select(
        Box::pin(writer.failed.notified()),
        Box::pin(reader.read(buf)),
    )
    .await
    {
        futures::future::Either::Left(_) => Err(io::Error::new(
            ErrorKind::BrokenPipe,
            "WiFi socket write failed",
        )),
        futures::future::Either::Right((result, _)) => result,
    }
}

struct DesktopWifiInner {
    writer: Option<Arc<WifiWriter>>,
    reader_task: Option<JoinHandle<()>>,
    endpoint: Option<String>,
    seq: u8,
    profile_id: u16,
}

impl Default for DesktopWifiSession {
    fn default() -> Self {
        let (responses, _) = broadcast::channel(32);
        Self {
            inner: Arc::new(Mutex::new(DesktopWifiInner {
                writer: None,
                reader_task: None,
                endpoint: None,
                seq: REQUEST_SEQ_MIN,
                profile_id: CPR_PROFILE_ID,
            })),
            responses,
            operation: Mutex::new(()),
            history_request_id: AtomicU64::new(0),
        }
    }
}

impl DesktopWifiSession {
    fn begin_history_request(&self, request_id: u64) {
        self.history_request_id
            .fetch_max(request_id, Ordering::AcqRel);
    }

    fn history_request_is_current(&self, request_id: u64) -> bool {
        self.history_request_id.load(Ordering::Acquire) == request_id
    }

    async fn connect(
        &self,
        app: AppHandle,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let endpoint = endpoint(&request)?;
        let profile_id = require_wifi_profile(request.profile_id)?;
        let pairing_pin = request
            .pairing_pin
            .as_deref()
            .filter(|pin| !pin.is_empty())
            .ok_or_else(|| pairing_pin_required("首次连接需要输入设备 PIN"))?;
        validate_pairing_pin(pairing_pin)?;
        let started_at = std::time::Instant::now();
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.tcp.connecting",
            &format!("endpoint={endpoint} timeout_ms={TCP_CONNECT_TIMEOUT_MS}"),
        );
        emit_connection_state(&app, "connecting", Some(&endpoint), None)?;
        let _ = self.disconnect_inner().await;

        let addr: SocketAddr = endpoint
            .parse()
            .map_err(|error| format!("WiFi 地址无效：{error}"))?;
        let mut stream = timeout(
            Duration::from_millis(TCP_CONNECT_TIMEOUT_MS),
            TcpStream::connect(addr),
        )
        .await
        .map_err(|raw_error| {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.tcp.timeout",
                &format!(
                    "endpoint={endpoint} elapsed_ms={} raw_error={raw_error:?}",
                    started_at.elapsed().as_millis()
                ),
            );
            "WiFi 连接超时".to_string()
        })?
        .map_err(|raw_error| {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.tcp.failed",
                &format!(
                    "endpoint={endpoint} elapsed_ms={} error_kind={:?} raw_error={raw_error:?}",
                    started_at.elapsed().as_millis(),
                    raw_error.kind()
                ),
            );
            wifi_connect_error(&raw_error)
        })?;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.tcp.connected",
            &format!(
                "endpoint={endpoint} elapsed_ms={}",
                started_at.elapsed().as_millis()
            ),
        );
        stream.set_nodelay(true).map_err(|error| {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.tcp.configure_failed",
                &format!("endpoint={endpoint} raw_error={error:?}"),
            );
            format!("无法配置 WiFi TCP：{error}")
        })?;

        // The module can accept TCP before SocketSeed reaches the MCU. Keep
        // this socket open and retry Hello, as LAN discovery already does.
        let connected = probe_device_identity(&mut stream, &endpoint, &[profile_id])
            .await
            .map_err(|raw_error| {
                crate::diagnostic_log::event(
                    "ERROR",
                    "telemetry.hello.response_failed",
                    &format!(
                        "endpoint={endpoint} profile_id={:?} raw_error={raw_error:?}",
                        request.profile_id
                    ),
                );
                raw_error
            })?;
        let profile_id = connected.profile_id;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.hello.succeeded",
            &format!(
                "endpoint={endpoint} profile_id={profile_id} total_elapsed_ms={}",
                started_at.elapsed().as_millis()
            ),
        );

        let (reader, writer) = stream.into_split();
        let writer = Arc::new(WifiWriter::new(writer));
        // Register under the same lock the reader uses for terminal cleanup.
        // Otherwise an immediate EOF can be cleared before this session exists.
        let mut inner = self.inner.lock().await;
        let reader_task = spawn_reader(
            app.clone(),
            endpoint.clone(),
            reader,
            writer.clone(),
            self.responses.clone(),
            self.inner.clone(),
        );

        inner.writer = Some(writer);
        inner.reader_task = Some(reader_task);
        inner.endpoint = Some(endpoint.clone());
        inner.seq = REQUEST_SEQ_MIN + 1;
        inner.profile_id = profile_id;
        drop(inner);

        self.authenticate(pairing_pin).await.map_err(|error| {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.auth.failed",
                &format!("endpoint={endpoint} reason={error:?}"),
            );
            error
        })?;
        let inner = self.inner.lock().await;
        if inner.endpoint.as_deref() != Some(endpoint.as_str()) {
            return Err("WiFi 连接在认证完成时已中断".into());
        }
        emit_connection_state(&app, "connected", Some(&endpoint), None)?;
        Ok(connected)
    }

    async fn authenticate(&self, pairing_pin: &str) -> Result<(), String> {
        let response = self
            .request(
                FrameType::AuthRequest,
                pairing_pin.as_bytes(),
                &[FrameType::AuthResult],
            )
            .await?;
        wifi_auth_result(response.payload())
    }

    async fn adopt_connected_stream(
        &self,
        app: AppHandle,
        endpoint: String,
        stream: TcpStream,
        next_seq: u8,
        profile_id: u16,
    ) -> Result<(), String> {
        stream
            .set_nodelay(true)
            .map_err(|error| format!("无法配置 WiFi TCP：{error}"))?;
        let (reader, writer) = stream.into_split();
        let writer = Arc::new(WifiWriter::new(writer));
        // Register under the same lock the reader uses for terminal cleanup.
        // Otherwise an immediate EOF can be cleared before this session exists.
        let mut inner = self.inner.lock().await;
        let reader_task = spawn_reader(
            app.clone(),
            endpoint.clone(),
            reader,
            writer.clone(),
            self.responses.clone(),
            self.inner.clone(),
        );
        inner.writer = Some(writer);
        inner.reader_task = Some(reader_task);
        inner.endpoint = Some(endpoint.clone());
        inner.seq = next_seq;
        inner.profile_id = profile_id;
        emit_connection_state(&app, "connected", Some(&endpoint), None)
    }

    async fn disconnect(&self, app: AppHandle) -> Result<(), String> {
        if let Some(endpoint) = self.disconnect_inner().await {
            emit_connection_state(&app, "disconnected", Some(&endpoint), None)?;
        }
        Ok(())
    }

    async fn disconnect_inner(&self) -> Option<String> {
        let (writer, task, endpoint) = {
            let mut inner = self.inner.lock().await;
            (
                inner.writer.take(),
                inner.reader_task.take(),
                inner.endpoint.take().unwrap_or_default(),
            )
        };

        if !endpoint.is_empty() {
            crate::diagnostic_log::event(
                "INFO",
                "telemetry.tcp.disconnect.started",
                &format!("endpoint={endpoint}"),
            );
        }

        if let Some(writer) = writer.as_ref() {
            match timeout(TCP_DISCONNECT_TIMEOUT, async {
                let mut stream = writer.stream.lock().await;
                shutdown_write_half(&mut *stream).await
            })
            .await
            {
                Ok(Ok(())) => crate::diagnostic_log::event(
                    "INFO",
                    "telemetry.tcp.disconnect.write_shutdown",
                    &format!("endpoint={endpoint}"),
                ),
                Ok(Err(raw_error)) => crate::diagnostic_log::event(
                    "WARN",
                    "telemetry.tcp.disconnect.write_shutdown_failed",
                    &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                ),
                Err(_) => crate::diagnostic_log::event(
                    "WARN",
                    "telemetry.tcp.disconnect.write_shutdown_timeout",
                    &format!("endpoint={endpoint}"),
                ),
            }
        }
        if let Some(task) = task {
            task.abort();
            // 与 BLE 一样，取消只是请求；等待 reader 真正退出后才允许创建新 socket，
            // 避免旧 reader 迟到清理掉同 endpoint 的新会话。
            let _ = timeout(TCP_DISCONNECT_TIMEOUT, task).await;
        }
        if !endpoint.is_empty() {
            crate::diagnostic_log::event(
                "INFO",
                "telemetry.tcp.disconnect.completed",
                &format!("endpoint={endpoint}"),
            );
        }
        if endpoint.is_empty() {
            None
        } else {
            Some(endpoint)
        }
    }

    async fn write_command(&self, frame_type: FrameType) -> Result<CprFrame, String> {
        self.write_frame(frame_type, &[]).await
    }

    async fn write_frame(&self, frame_type: FrameType, payload: &[u8]) -> Result<CprFrame, String> {
        let (writer, seq, profile_id) = {
            let mut inner = self.inner.lock().await;
            let writer = inner
                .writer
                .as_ref()
                .cloned()
                .ok_or_else(|| "WiFi 未连接".to_string())?;
            let seq = take_request_seq(&mut inner.seq);
            (writer, seq, inner.profile_id)
        };

        let mut frame = CprFrame::new_for_profile(profile_id, frame_type, seq, payload)
            .map_err(|_| "无法创建 WiFi 请求".to_string())?;
        if let Err(error) = write_encoded_frame(&writer, frame.to_device_frame()).await {
            frame.zeroize_payload();
            return Err(error);
        }
        Ok(frame)
    }

    async fn request(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
    ) -> Result<CprFrame, String> {
        self.request_with_timeout(frame_type, payload, expected, RESPONSE_TIMEOUT_MS)
            .await
    }

    async fn request_with_timeout(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        timeout_ms: u64,
    ) -> Result<CprFrame, String> {
        let mut responses = self.responses.subscribe();
        let mut frame = self.write_frame(frame_type, payload).await?;
        let seq = frame.seq();
        let profile_id = frame.profile_id();
        frame.zeroize_payload();
        let result =
            wait_for_response_with_timeout(&mut responses, profile_id, seq, expected, timeout_ms)
                .await;
        if let Err(error) = &result {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.wifi.protocol.response_error",
                &format!(
                    "request_type={frame_type:?} profile_id=0x{profile_id:04X} seq={seq} timeout_ms={timeout_ms} raw_error={error:?}"
                ),
            );
        }
        result
    }

    async fn get_status(&self, endpoint: &str) -> Result<Option<TelemetryStatusEvent>, String> {
        let _operation = self.operation.lock().await;
        let response = self
            .request(FrameType::GetStatus, &[], &[FrameType::Status])
            .await?;
        decode_status_snapshot(endpoint, &response)
    }

    async fn get_battery(&self) -> Result<TelemetryBatteryDetails, String> {
        let _operation = self.operation.lock().await;
        let response = self
            .request(FrameType::GetBattery, &[], &[FrameType::Battery])
            .await?;
        let battery = BatteryPayload::decode(response.payload())
            .map_err(|_| "设备电池详情响应格式不正确".to_string())?;
        Ok(battery_details(battery))
    }

    async fn get_usage_time(&self) -> Result<UsageTimeDetails, String> {
        let _operation = self.operation.lock().await;
        if self.inner.lock().await.profile_id != CPR_PROFILE_ID {
            return Err("此设备不支持使用时长查询".into());
        }
        let response = self
            .request(FrameType::GetUsageTime, &[0], &[FrameType::UsageTime])
            .await?;
        let first = UsageTimePage::decode(response.payload(), 0)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        let response = self
            .request(
                FrameType::GetUsageTime,
                &[1, first.token],
                &[FrameType::UsageTime],
            )
            .await?;
        let second = UsageTimePage::decode(response.payload(), 1)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        let response = self
            .request(
                FrameType::GetUsageTime,
                &[2, first.token],
                &[FrameType::UsageTime],
            )
            .await?;
        let third = UsageTimePage::decode(response.payload(), 2)
            .map_err(|_| "设备使用时长响应格式不正确".to_string())?;
        first
            .combine(second, third)
            .map_err(|_| "设备使用时长快照不一致，请重试".to_string())
    }

    async fn load_history(&self, limit: usize) -> Result<Vec<HistoricalLogDto>, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let limit = limit.min(HISTORY_LOG_LIMIT_MAX);
        let mut logs = Vec::with_capacity(limit);
        let mut day_index = 0u16;
        let mut total_days = u16::MAX;

        while logs.len() < limit && day_index < total_days {
            let response = self
                .request_with_timeout(
                    FrameType::LogDayRequest,
                    &day_index.to_le_bytes(),
                    &[FrameType::LogDay],
                    LOG_QUERY_TIMEOUT_MS,
                )
                .await?;
            let day = LogDayPayload::decode(response.payload())
                .map_err(|_| "设备日志日期响应格式不正确".to_string())?;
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

    async fn load_history_page(
        &self,
        request: WifiHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let _operation = self.operation.lock().await;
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
                        return Ok(HistoryPageDto {
                            records,
                            next_cursor: (cursor.day_index < total_days).then_some(cursor),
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
            .request_with_timeout(
                FrameType::StoredLogRequest,
                request,
                &[FrameType::StoredLog],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let mut record = StoredLogPayload::decode_for_profile(profile_id, response.payload())
            .map_err(|_| "设备历史日志响应格式不正确".to_string())?;
        if profile_id == INJECTION_PROFILE_ID {
            let detail = self
                .request_with_timeout(
                    FrameType::StoredLogDetailRequest,
                    request,
                    &[FrameType::StoredLogDetail],
                    LOG_QUERY_TIMEOUT_MS,
                )
                .await?;
            record.injection = Some(
                InjectionLogDetail::decode(response.payload(), detail.payload())
                    .map_err(|_| "设备历史日志详情响应格式不正确".to_string())?,
            );
        }
        Ok(record)
    }

    async fn request_history_day(&self, day_index: u16) -> Result<LogDayPayload, String> {
        let response = self
            .request_with_timeout(
                FrameType::LogDayRequest,
                &day_index.to_le_bytes(),
                &[FrameType::LogDay],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        LogDayPayload::decode(response.payload())
            .map_err(|_| "设备日志日期响应格式不正确".to_string())
    }

    async fn load_log_storage(&self) -> Result<LogStorageDto, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let response = self
            .request_with_timeout(
                FrameType::LogStorageRequest,
                &[],
                &[FrameType::LogStorage],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let storage = LogStoragePayload::decode(response.payload())
            .map_err(|_| "设备日志存储响应格式不正确".to_string())?;
        if profile_id == crate::cpr_protocol::INJECTION_PROFILE_ID {
            return Ok(log_storage_dto(
                storage,
                LogModuleUsagePayload {
                    module_records: Vec::new(),
                },
            ));
        }
        let response = self
            .request_with_timeout(
                FrameType::LogModuleUsageRequest,
                &[],
                &[FrameType::LogModuleUsage],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let usage = LogModuleUsagePayload::decode_for_profile(profile_id, response.payload())
            .map_err(|_| "设备日志模块占用响应格式不正确".to_string())?;
        Ok(log_storage_dto(storage, usage))
    }
}

async fn shutdown_write_half<W>(writer: &mut W) -> io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    writer.shutdown().await
}

#[tauri::command]
pub async fn wifi_connect(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    request: WifiConnectRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<WifiConnectedDto, String> {
    crate::diagnostic_log::operation("wifi_connect", diagnostic_context, false, async {
        state.connect(app, request).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_scan_lan(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<LanWifiDeviceDto>, String> {
    crate::diagnostic_log::operation("wifi_scan_lan", diagnostic_context, false, async {

    // 2939 只有一个活动客户端；发现、在线探测与连接必须共用生命周期锁。
    let _lifecycle = state.lifecycle.lock().await;
    let interfaces =
        tokio::task::spawn_blocking(crate::network_interfaces::enumerate_ipv4_interfaces)
            .await
            .map_err(|_| "无法枚举当前局域网".to_string())??;
    let active_endpoints = state.session_endpoints().await;
    let candidates: Vec<_> = lan_discovery_candidates(&interfaces, DEVICE_TCP_PORT, None)
        .into_iter()
        .filter(|candidate| !active_endpoints.contains(&candidate.to_string()))
        .collect();
    let trusted = crate::trusted_wifi_device_store(&app)?.list_trusted()?;
    crate::diagnostic_log::event(
        "INFO",
        "telemetry.lan.discovery.started",
        &format!(
            "candidates={} connect_timeout_ms={TRUSTED_PROBE_CONNECT_TIMEOUT_MS}",
            candidates.len()
        ),
    );

    let mut probes = stream::iter(candidates)
        .map(|candidate| async move {
            probe_lan_device(
                candidate,
                Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
            )
            .await
        })
        .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
    let mut discovered = HashMap::new();
    let mut connect_timeouts = 0;
    let mut connect_failures = 0;
    let mut handshake_failures = 0;
    while let Some(result) = probes.next().await {
        let connected = match result {
            Ok(connected) => connected,
            Err(LanProbeError::ConnectTimeout) => {
                connect_timeouts += 1;
                continue;
            }
            Err(LanProbeError::ConnectFailed) => {
                connect_failures += 1;
                continue;
            }
            Err(LanProbeError::Handshake(_)) => {
                handshake_failures += 1;
                continue;
            }
        };
        let device = lan_device_from_probe(connected, &trusted);
        discovered.insert(device.device_id.clone(), device);
    }
    let mut devices: Vec<_> = discovered.into_values().collect();
    devices.sort_by(|left, right| left.device_id.cmp(&right.device_id));
    crate::diagnostic_log::event(
        "INFO",
        "telemetry.lan.discovery.finished",
        &format!(
            "devices={} connect_timeouts={connect_timeouts} connect_failures={connect_failures} handshake_failures={handshake_failures}",
            devices.len()
        ),
    );
    Ok(devices)
    }).await
}

/// Reports which trusted WiFi devices answer right now, for the overview cards.
///
/// Deliberately not `wifi_scan_lan`: overview presence should first probe each
/// trusted record's saved address, including unnumbered devices whose stable
/// identity cannot be recovered from HelloAck after a DHCP address change. This
/// matches the first tier used by `wifi_connect_trusted`.
#[tauri::command]
pub async fn wifi_trusted_presence(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<String>, String> {
    crate::diagnostic_log::operation("wifi_trusted_presence", diagnostic_context, true, async {
        let _lifecycle = state.lifecycle.lock().await;
        let trusted = crate::trusted_wifi_device_store(&app)?.list_trusted()?;
        let total = trusted.len();
        let active_endpoints = state.session_endpoints().await;
        // Records that a subnet sweep could still identify if the saved address fails.
        let numbered: Vec<(String, String)> = trusted
            .iter()
            .filter_map(|record| {
                let product_number = record.product_number.as_deref()?.trim();
                (!product_number.is_empty())
                    .then(|| (product_number.to_string(), record.device_id.clone()))
            })
            .collect();
        // One probe per trusted device, not a 254-address sweep, so it gets the same
        // patience the trusted reconnect gives the saved address. The sweep timeout
        // is tuned to fail fast on empty addresses and reports a real but slow-to-
        // answer device as unreachable.
        let mut reachable: Vec<String> = trusted
            .iter()
            .filter(|record| active_endpoints.contains(&record.endpoint))
            .map(|record| record.device_id.clone())
            .collect();
        let mut probes = stream::iter(
            trusted
                .into_iter()
                .filter(|record| !active_endpoints.contains(&record.endpoint)),
        )
        .map(|record| async move {
            let Some(addr) = trusted_presence_saved_endpoint(&record) else {
                crate::diagnostic_log::event(
                    "INFO",
                    "telemetry.trusted.presence.unreachable",
                    &format!(
                        "device_id={} endpoint={} reason=invalid saved endpoint",
                        record.device_id, record.endpoint
                    ),
                );
                return None;
            };
            match probe_presence_device(addr).await {
                Ok(connected) if trusted_identity_matches(&record, &connected) => {
                    Some(record.device_id)
                }
                Ok(_) => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.trusted.presence.identity_mismatch",
                        &format!(
                            "device_id={} endpoint={}",
                            record.device_id, record.endpoint
                        ),
                    );
                    None
                }
                Err(error) => {
                    crate::diagnostic_log::event(
                        "INFO",
                        "telemetry.trusted.presence.unreachable",
                        &format!(
                            "device_id={} endpoint={} reason={error}",
                            record.device_id, record.endpoint
                        ),
                    );
                    None
                }
            }
        })
        .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
        while let Some(result) = probes.next().await {
            if let Some(device_id) = result {
                reachable.push(device_id);
            }
        }

        // Second tier, mirroring `discover_trusted_device`: a numbered device whose
        // lease moved is still connectable through a sweep, so presence has to find
        // it too. Otherwise a disabled connect button would hide a working path.
        let missing_numbered: Vec<_> = numbered
            .into_iter()
            .filter(|(_, device_id)| !reachable.contains(device_id))
            .collect();
        if !missing_numbered.is_empty() {
            let interfaces =
                tokio::task::spawn_blocking(crate::network_interfaces::enumerate_ipv4_interfaces)
                    .await
                    .map_err(|_| "无法枚举当前局域网".to_string())??;
            let candidates = lan_discovery_candidates(&interfaces, DEVICE_TCP_PORT, None)
                .into_iter()
                .filter(|candidate| !active_endpoints.contains(&candidate.to_string()));
            let wanted: HashMap<_, _> = missing_numbered.into_iter().collect();
            let mut sweep = stream::iter(candidates)
                .map(|candidate| async move {
                    probe_lan_device(
                        candidate,
                        Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
                    )
                    .await
                    .ok()
                })
                .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
            while let Some(result) = sweep.next().await {
                let Some(connected) = result else { continue };
                let Some(product_number) = connected
                    .product_number
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                else {
                    continue;
                };
                if let Some(device_id) = wanted.get(product_number)
                    && !reachable.contains(device_id)
                {
                    reachable.push(device_id.clone());
                }
            }
        }

        reachable.sort();
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.trusted.presence.finished",
            &format!("trusted={total} reachable={}", reachable.len()),
        );
        Ok(reachable)
    })
    .await
}

#[tauri::command]
pub async fn wifi_connect_trusted(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    request: WifiTrustedConnectRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<WifiConnectedDto, String> {
    crate::diagnostic_log::operation("wifi_connect_trusted", diagnostic_context, false, async {
        state.connect_trusted(app, request).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_disconnect(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("wifi_disconnect", diagnostic_context, false, async {
        state.disconnect(app, &request.endpoint).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_start_stream(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("wifi_start_stream", diagnostic_context, false, async {
        state
            .write_command(&request.endpoint, FrameType::StartStream)
            .await
    })
    .await
}

#[tauri::command]
pub async fn wifi_get_status(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Option<TelemetryStatusEvent>, String> {
    crate::diagnostic_log::operation("wifi_get_status", diagnostic_context, true, async {
        state.get_status(&request.endpoint).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_get_battery(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<TelemetryBatteryDetails, String> {
    crate::diagnostic_log::operation("wifi_get_battery", diagnostic_context, true, async {
        state.get_battery(&request.endpoint).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_get_usage_time(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<UsageTimeDetails, String> {
    crate::diagnostic_log::operation("wifi_get_usage_time", diagnostic_context, true, async {
        state.get_usage_time(&request.endpoint).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_load_history(
    state: State<'_, DesktopWifiState>,
    request: WifiHistoryRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<HistoricalLogDto>, String> {
    crate::diagnostic_log::operation("wifi_load_history", diagnostic_context, false, async {
        state.load_history(&request.endpoint, request.limit).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_load_history_page(
    state: State<'_, DesktopWifiState>,
    request: WifiHistoryPageRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<HistoryPageDto, String> {
    crate::diagnostic_log::operation("wifi_load_history_page", diagnostic_context, true, async {
        state.load_history_page(request).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_load_log_storage(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<LogStorageDto, String> {
    crate::diagnostic_log::operation("wifi_load_log_storage", diagnostic_context, true, async {
        state.load_log_storage(&request.endpoint).await
    })
    .await
}

#[tauri::command]
pub async fn wifi_stop_stream(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation("wifi_stop_stream", diagnostic_context, false, async {
        state
            .write_command(&request.endpoint, FrameType::StopStream)
            .await
    })
    .await
}

fn endpoint(request: &WifiConnectRequest) -> Result<String, String> {
    let host = request.host.trim();
    if host.is_empty() {
        return Err("请输入 WiFi 设备 IP".to_string());
    }
    if request.port == 0 {
        return Err("WiFi 端口无效".to_string());
    }
    Ok(format!("{host}:{}", request.port))
}

fn validate_pairing_pin(pairing_pin: &str) -> Result<(), String> {
    if pairing_pin.len() == PAIRING_PIN_LEN && pairing_pin.bytes().all(|byte| byte.is_ascii_digit())
    {
        Ok(())
    } else {
        Err("WiFi 密码错误".to_string())
    }
}

fn pairing_pin_required(message: impl AsRef<str>) -> String {
    format!("{PAIRING_PIN_REQUIRED_PREFIX}{}", message.as_ref())
}

fn wifi_auth_result(payload: &[u8]) -> Result<(), String> {
    match payload {
        [0] => Ok(()),
        [1] => Err("WiFi 配对码错误".to_string()),
        [2] => Err("WiFi 配对失败次数过多，请 30 秒后重试".to_string()),
        [3] => Err("设备要求先完成 WiFi 配对认证".to_string()),
        _ => Err("设备返回了无效的 WiFi 配对结果".to_string()),
    }
}

#[derive(Debug)]
enum LanProbeError {
    ConnectTimeout,
    ConnectFailed,
    Handshake(String),
}

async fn probe_presence_device(addr: SocketAddr) -> Result<WifiConnectedDto, LanProbeError> {
    let mut result = probe_lan_device(addr, Duration::from_millis(TCP_CONNECT_TIMEOUT_MS)).await;
    for attempt in 1..3 {
        // 主动断开后模组还在释放旧 seed，此时新探测可能立即被关闭。
        // 只对保存的端点有限重试，避免瞬时 EOF 让信任卡片停在未在线。
        if result.is_ok() || matches!(result, Err(LanProbeError::ConnectTimeout)) {
            return result;
        }
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.trusted.presence.retry",
            &format!("endpoint={addr} attempt={attempt} reason=连接暂未就绪，等待设备释放后重试"),
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
        result = probe_lan_device(addr, Duration::from_millis(TCP_CONNECT_TIMEOUT_MS)).await;
    }
    result
}

impl std::fmt::Display for LanProbeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ConnectTimeout => f.write_str("局域网设备建连超时"),
            Self::ConnectFailed => f.write_str("局域网地址没有设备响应"),
            Self::Handshake(reason) => f.write_str(reason),
        }
    }
}

async fn probe_lan_device(
    addr: SocketAddr,
    connect_timeout: Duration,
) -> Result<WifiConnectedDto, LanProbeError> {
    probe_lan_device_with_connect(addr, connect_timeout, TcpStream::connect(addr)).await
}

async fn probe_lan_device_with_connect(
    addr: SocketAddr,
    connect_timeout: Duration,
    connect: impl std::future::Future<Output = io::Result<TcpStream>>,
) -> Result<WifiConnectedDto, LanProbeError> {
    let started = std::time::Instant::now();
    let mut stream = timeout(connect_timeout, connect)
        .await
        .map_err(|_| LanProbeError::ConnectTimeout)?
        .map_err(|_| LanProbeError::ConnectFailed)?;
    stream
        .set_nodelay(true)
        .map_err(|_| LanProbeError::ConnectFailed)?;

    let connect_elapsed_ms = started.elapsed().as_millis();
    let result = probe_device_identity(
        &mut stream,
        &addr.to_string(),
        &[
            CPR_PROFILE_ID,
            INFUSION_PROFILE_ID,
            crate::cpr_protocol::INJECTION_PROFILE_ID,
        ],
    )
    .await;
    // 只逐项记录端口已连接的地址；空地址的失败由扫描汇总，避免刷屏。
    match &result {
        Ok(connected) => crate::diagnostic_log::event(
            "INFO",
            "telemetry.lan.probe.succeeded",
            &format!(
                "endpoint={addr} connect_elapsed_ms={connect_elapsed_ms} total_elapsed_ms={} profile_id={} result=设备识别成功",
                started.elapsed().as_millis(),
                connected.profile_id
            ),
        ),
        Err(reason) => crate::diagnostic_log::event(
            "WARN",
            "telemetry.lan.probe.handshake_failed",
            &format!(
                "endpoint={addr} connect_elapsed_ms={connect_elapsed_ms} total_elapsed_ms={} reason={reason}",
                started.elapsed().as_millis()
            ),
        ),
    }
    result.map_err(LanProbeError::Handshake)
}

fn require_wifi_profile(profile_id: Option<u16>) -> Result<u16, String> {
    match profile_id {
        Some(
            profile_id @ (CPR_PROFILE_ID
            | INFUSION_PROFILE_ID
            | crate::cpr_protocol::INJECTION_PROFILE_ID),
        ) => Ok(profile_id),
        _ => Err("WiFi 设备缺少有效的协议类型，请重新选择设备".to_string()),
    }
}

async fn probe_device_identity(
    stream: &mut TcpStream,
    endpoint: &str,
    profiles: &[u16],
) -> Result<WifiConnectedDto, String> {
    /*
     * 同一台 2939 TCP server 只有一条当前 seed。若 profile 1 探测无响应后先
     * 断开再为 profile 2 重连，第二次 connect 会与设备侧 seed 回收/对账竞争。
     * 和小程序保持一致：在同一 TCP 会话内连续发送各 profile 的 HELLO，设备只应答自己
     * 的 profile。
     */
    let mut parser = WifiEnvelopeParser::new();
    for _ in 0..LAN_PROBE_HELLO_ATTEMPTS {
        for &profile_id in profiles {
            write_probe_frame(stream, profile_id, FrameType::Hello, REQUEST_SEQ_MIN, &[]).await?;
        }
        // TCP 建连可能早于固件登记 SocketSeed；同一连接内重发免认证 Hello，
        // 保留解析器中的半帧，避免断开重连再次撞上连接号回收窗口。
        if let Ok(result) = timeout(
            Duration::from_millis(TRUSTED_PROBE_RESPONSE_TIMEOUT_MS),
            read_probe_hello_ack(stream, endpoint, &mut parser),
        )
        .await
        {
            let connected = result?;
            if !profiles.contains(&connected.profile_id) {
                return Err("WiFi 握手设备协议类型不匹配".to_string());
            }
            return Ok(connected);
        }
    }
    Err("局域网设备握手超时".to_string())
}

async fn discover_trusted_device(
    record: &TrustedWifiDeviceRecord,
    pairing_pin: &str,
) -> Result<(String, TcpStream, WifiConnectedDto), String> {
    require_wifi_profile(record.profile_id)?;
    let saved_addr: SocketAddr = record
        .endpoint
        .parse()
        .map_err(|_| "已配网设备保存的网络地址无效".to_string())?;
    match probe_trusted_device(
        saved_addr,
        record,
        pairing_pin,
        Duration::from_millis(TCP_CONNECT_TIMEOUT_MS),
    )
    .await
    {
        Ok(discovered) => return Ok(discovered),
        Err(error) if error.starts_with("WIFI_PAIRING_") => return Err(error),
        Err(_) => {}
    }

    if record.product_number.is_none() {
        return Err("无法连接已配网设备；该设备没有可用于局域网重新发现的编号".to_string());
    }
    let interfaces =
        tokio::task::spawn_blocking(crate::network_interfaces::enumerate_ipv4_interfaces)
            .await
            .map_err(|_| "无法枚举当前局域网".to_string())??;
    let saved_ip = match saved_addr.ip() {
        std::net::IpAddr::V4(ip) => Some(ip),
        std::net::IpAddr::V6(_) => None,
    };
    let candidates = lan_discovery_candidates(&interfaces, saved_addr.port(), saved_ip);
    crate::diagnostic_log::event(
        "INFO",
        "telemetry.trusted.discovery.started",
        &format!(
            "device_id={} candidates={}",
            record.device_id,
            candidates.len()
        ),
    );
    let record = Arc::new(record.clone());
    let mut probes = stream::iter(candidates)
        .map(|candidate| {
            let record = Arc::clone(&record);
            async move {
                probe_trusted_device(
                    candidate,
                    &record,
                    pairing_pin,
                    Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
                )
                .await
            }
        })
        .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
    let mut pairing_error = None;
    while let Some(result) = probes.next().await {
        match result {
            Ok(discovered) => return Ok(discovered),
            Err(error) if error.starts_with("WIFI_PAIRING_") => {
                pairing_error = Some(error);
            }
            Err(_) => {}
        }
    }
    if let Some(error) = pairing_error {
        return Err(error);
    }
    Err("找不到已配网设备；请确认电脑和设备位于同一局域网".to_string())
}

async fn probe_trusted_device(
    addr: SocketAddr,
    record: &TrustedWifiDeviceRecord,
    pairing_pin: &str,
    connect_timeout: Duration,
) -> Result<(String, TcpStream, WifiConnectedDto), String> {
    let profile_id = require_wifi_profile(record.profile_id)?;
    let mut stream = timeout(connect_timeout, TcpStream::connect(addr))
        .await
        .map_err(|_| "探测已配网设备超时".to_string())?
        .map_err(|_| "探测地址没有设备响应".to_string())?;
    stream
        .set_nodelay(true)
        .map_err(|_| "无法配置已配网设备探测连接".to_string())?;
    let endpoint = addr.to_string();
    let connected = probe_device_identity(&mut stream, &endpoint, &[profile_id]).await?;
    let profile_id = connected.profile_id;
    if !trusted_identity_matches(record, &connected) {
        return Err("网络地址上的设备与信任记录不匹配".to_string());
    }
    write_probe_frame(
        &mut stream,
        profile_id,
        FrameType::AuthRequest,
        REQUEST_SEQ_MIN + 1,
        pairing_pin.as_bytes(),
    )
    .await?;
    let auth = timeout(
        Duration::from_millis(TRUSTED_PROBE_RESPONSE_TIMEOUT_MS),
        read_probe_response(
            &mut stream,
            profile_id,
            REQUEST_SEQ_MIN + 1,
            FrameType::AuthResult,
            "无法读取已配网设备鉴权响应",
        ),
    )
    .await
    .map_err(|_| "已配网设备鉴权超时".to_string())??;
    probe_wifi_auth_result(auth.payload())?;
    Ok((endpoint, stream, connected))
}

async fn write_probe_frame(
    stream: &mut TcpStream,
    profile_id: u16,
    frame_type: FrameType,
    seq: u8,
    payload: &[u8],
) -> Result<(), String> {
    let mut frame = CprFrame::new_for_profile(profile_id, frame_type, seq, payload)
        .map_err(|_| "无法创建局域网设备请求".to_string())?;
    let raw = Zeroizing::new(frame.encode());
    let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
    frame.zeroize_payload();
    stream
        .write_all(encoded.as_slice())
        .await
        .map_err(|_| "无法发送局域网设备请求".to_string())
}

async fn read_probe_response(
    stream: &mut TcpStream,
    profile_id: u16,
    seq: u8,
    frame_type: FrameType,
    read_error: &str,
) -> Result<CprFrame, String> {
    let mut parser = WifiEnvelopeParser::new();
    let mut buf = [0u8; 256];
    loop {
        let read_len = stream
            .read(&mut buf)
            .await
            .map_err(|_| read_error.to_string())?;
        if read_len == 0 {
            return Err("局域网设备在响应前关闭了连接".to_string());
        }
        for decoded in parser.push_bytes(&buf[..read_len]) {
            let Ok(frame) = decoded else { continue };
            let Ok(frame) = CprFrame::try_from(&frame) else {
                continue;
            };
            if frame.profile_id() == profile_id
                && frame.seq() == seq
                && frame.frame_type() == frame_type
            {
                return Ok(frame);
            }
        }
    }
}

async fn read_probe_hello_ack(
    stream: &mut TcpStream,
    endpoint: &str,
    parser: &mut WifiEnvelopeParser,
) -> Result<WifiConnectedDto, String> {
    let mut buf = [0u8; 256];
    loop {
        let read_len = stream
            .read(&mut buf)
            .await
            .map_err(|_| "无法读取已配网设备握手".to_string())?;
        if read_len == 0 {
            return Err("已配网设备在握手前关闭了连接".to_string());
        }
        for decoded in parser.push_bytes(&buf[..read_len]) {
            let Ok(frame) = decoded else { continue };
            let Ok(frame) = CprFrame::try_from(&frame) else {
                continue;
            };
            if frame.seq() == REQUEST_SEQ_MIN && frame.frame_type() == FrameType::HelloAck {
                return connected_dto_from_hello_ack(endpoint, &frame);
            }
        }
    }
}

fn trusted_identity_matches(
    record: &TrustedWifiDeviceRecord,
    connected: &WifiConnectedDto,
) -> bool {
    if require_wifi_profile(record.profile_id).ok() != Some(connected.profile_id) {
        return false;
    }
    match record.product_number.as_deref() {
        Some(expected) => connected.product_number.as_deref() == Some(expected),
        None => connected.product_number.is_none(),
    }
}

fn lan_device_from_probe(
    connected: WifiConnectedDto,
    trusted: &[crate::trusted_wifi_devices::TrustedWifiDeviceRecord],
) -> LanWifiDeviceDto {
    let product_number = connected
        .product_number
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let trusted_record = match product_number {
        Some(product_number) => trusted.iter().find(|record| {
            record.product_number.as_deref() == Some(product_number)
                || record.device_id == product_number
        }),
        /* DHCP endpoint 不是设备身份；无编号设备必须重新 PIN 鉴权。 */
        None => None,
    };
    let device_id = product_number
        .map(str::to_string)
        .or_else(|| trusted_record.map(|record| record.device_id.clone()))
        .unwrap_or_else(|| connected.endpoint.clone());
    let advertised_name = trusted_record
        .map(|record| record.advertised_name.clone())
        .or_else(|| product_number.map(str::to_string))
        .unwrap_or_else(|| connected.model.clone());

    LanWifiDeviceDto {
        device_id,
        advertised_name,
        endpoint: connected.endpoint,
        product_number: connected.product_number,
        model: connected.model,
        firmware: connected.firmware,
        profile_id: connected.profile_id,
        trusted: trusted_record.is_some(),
        alias: trusted_record.map(|record| record.alias.clone()),
    }
}

fn probe_wifi_auth_result(payload: &[u8]) -> Result<(), String> {
    match payload {
        [0] => Ok(()),
        [2] => Err("WIFI_PAIRING_LOCKED:WiFi 配对暂时锁定".to_string()),
        [1] => Err("WIFI_PAIRING_INVALID:保存的 WiFi PIN 已失效".to_string()),
        [3] => Err("WIFI_PAIRING_REQUIRED:设备仍要求完成 WiFi 配对认证".to_string()),
        _ => Err("WIFI_PAIRING_RESPONSE_INVALID:设备返回了无效的 WiFi 配对结果".to_string()),
    }
}

fn lan_discovery_candidates(
    interfaces: &[Ipv4Interface],
    port: u16,
    excluded_ip: Option<Ipv4Addr>,
) -> Vec<SocketAddr> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    let mut ordered: Vec<_> = interfaces
        .iter()
        .filter(|interface| crate::network_interfaces::supports_directed_broadcast(interface))
        .collect();
    ordered.sort_by_key(|interface| !interface.is_default);
    for interface in ordered {
        let scan_prefix = interface.prefix_length.max(24);
        if scan_prefix > 30 {
            continue;
        }
        let mask = u32::MAX << (32 - scan_prefix);
        let network = u32::from(interface.address) & mask;
        let broadcast = network | !mask;
        for raw in network.saturating_add(1)..broadcast {
            let ip = Ipv4Addr::from(raw);
            if ip == interface.address || excluded_ip == Some(ip) {
                continue;
            }
            let candidate = SocketAddr::from((ip, port));
            if seen.insert(candidate) {
                candidates.push(candidate);
            }
        }
    }
    candidates
}

fn wifi_connect_error(error: &io::Error) -> String {
    match error.kind() {
        ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => {
            "电脑无法连接设备上报的 Wi-Fi 地址，请确认设备当前的 IP 地址和联网状态".to_string()
        }
        ErrorKind::ConnectionRefused => "设备 WiFi 服务尚未就绪，请稍后重试".to_string(),
        _ => "无法连接 WiFi 设备，请确认电脑和设备位于同一局域网".to_string(),
    }
}

fn spawn_reader(
    app: AppHandle,
    endpoint: String,
    mut reader: tokio::net::tcp::OwnedReadHalf,
    writer: Arc<WifiWriter>,
    responses: broadcast::Sender<DeviceFrame>,
    inner: Arc<Mutex<DesktopWifiInner>>,
) -> JoinHandle<()> {
    let context = crate::diagnostic_log::current_context();
    tauri::async_runtime::spawn(crate::diagnostic_log::with_context(context, async move {
        let mut parser = WifiEnvelopeParser::new();
        let mut pulse_ox_trace = PulseOxSampleTrace::default();
        let mut buf = [0u8; 256];
        let mut silent_intervals = 0u32;

        loop {
            match timeout(
                DEVICE_READ_HEALTH_CHECK_INTERVAL,
                read_or_write_failure(&mut reader, &writer, &mut buf),
            )
            .await
            {
                Ok(Ok(0)) => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.tcp.eof",
                        &format!("endpoint={endpoint} reason=peer_closed"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_connection_state(&app, "disconnected", Some(&endpoint), None);
                    return;
                }
                Ok(Ok(read_len)) => {
                    silent_intervals = 0;
                    for decoded in parser.push_bytes(&buf[..read_len]) {
                        match decoded {
                            Ok(frame) => {
                                let _ = app.emit(
                                    "device-frame",
                                    DeviceFrameEvent::new(format!("wifi:{endpoint}"), &frame),
                                );
                                let _ = responses.send(frame.clone());
                                match CprFrame::try_from(&frame) {
                                    Ok(cpr_frame) => {
                                        emit_decoded_frame(
                                            &app,
                                            &endpoint,
                                            &writer,
                                            &cpr_frame,
                                            &mut pulse_ox_trace,
                                        )
                                        .await;
                                    }
                                    Err(crate::cpr_protocol::ProtocolError::BadProfile) => {}
                                    Err(_) => {
                                        let _ = emit_connection_state(
                                            &app,
                                            "warning",
                                            Some(&endpoint),
                                            Some("设备发送了无法识别的 WiFi 数据"),
                                        );
                                    }
                                }
                            }
                            Err(_) => {
                                let _ = emit_connection_state(
                                    &app,
                                    "warning",
                                    Some(&endpoint),
                                    Some("收到的 WiFi 数据已损坏"),
                                );
                            }
                        }
                    }
                }
                Ok(Err(raw_error)) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.tcp.reader_failed",
                        &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_remote_disconnect(
                        &app,
                        Some(&endpoint),
                        "linkLost",
                        "WiFi 连接已中断，请重新连接设备",
                    );
                    return;
                }
                Err(_) => {
                    silent_intervals = silent_intervals.saturating_add(1);
                    if silent_intervals == 1 || silent_intervals.is_multiple_of(5) {
                        crate::diagnostic_log::event(
                            "WARN",
                            "telemetry.tcp.idle_but_open",
                            &format!(
                                "endpoint={endpoint} silent_ms={} intervals={silent_intervals}",
                                DEVICE_READ_HEALTH_CHECK_INTERVAL.as_millis()
                            ),
                        );
                    }
                    continue;
                }
            }
        }
    }))
}

async fn write_encoded_frame(
    writer: &Arc<WifiWriter>,
    mut frame: DeviceFrame,
) -> Result<(), String> {
    let raw = Zeroizing::new(frame.encode());
    let envelope = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
    let mut stream = writer.stream.lock().await;
    let result = stream
        .write_all(envelope.as_slice())
        .await
        .map_err(|raw_error| {
            writer.failed.notify_one();
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.tcp.write_failed",
                &format!("raw_error={raw_error:?}"),
            );
            "无法向设备发送 WiFi 数据".to_string()
        });
    frame.zeroize_payload();
    result
}

async fn wait_for_response(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
) -> Result<CprFrame, String> {
    wait_for_response_with_timeout(responses, profile_id, seq, expected, RESPONSE_TIMEOUT_MS).await
}

async fn wait_for_response_with_timeout(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
    timeout_ms: u64,
) -> Result<CprFrame, String> {
    timeout(Duration::from_millis(timeout_ms), async {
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
                            "telemetry.wifi.protocol.rx",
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
                            "telemetry.wifi.protocol.decode_error",
                            &format!(
                                "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} raw_error={error:?}",
                                device_frame.opcode(),
                                device_frame.payload().len(),
                            ),
                        );
                        "设备返回了无法识别的 WiFi 响应".to_string()
                    })?;
                    if expected.contains(&frame.frame_type()) {
                        return Ok(frame);
                    }
                    if frame.frame_type() == FrameType::Error {
                        return Err(device_error_message("WiFi", &frame));
                    }
                    if expected_contains_log_response(expected) {
                        crate::diagnostic_log::event(
                            "DEBUG",
                            "telemetry.wifi.protocol.matcher_reject",
                            &format!(
                                "profile_id=0x{profile_id:04X} opcode=0x{:02X} seq={seq} payload_len={} matcher=opcode-mismatch expected={expected:?}",
                                frame.frame_type() as u8,
                                frame.payload().len(),
                            ),
                        );
                    }
                }
                Err(broadcast::error::RecvError::Lagged(count)) => {
                    crate::diagnostic_log::record("WARN", "telemetry.wifi.responses.lagged", serde_json::json!({"dropped": count, "seq": seq, "profile_id": profile_id}));
                    continue;
                },
                Err(broadcast::error::RecvError::Closed) => {
                    return Err("WiFi 响应通道已关闭".to_string());
                }
            }
        }
    })
    .await
    .map_err(|_| "等待 WiFi 响应超时".to_string())?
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
    endpoint: &str,
    writer: &Arc<WifiWriter>,
    frame: &CprFrame,
    pulse_ox_trace: &mut PulseOxSampleTrace,
) {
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
                    let _ = write_encoded_frame(writer, ack.to_device_frame()).await;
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
                        let _ = timeout(
                            Duration::from_millis(250),
                            write_encoded_frame(writer, ack.to_device_frame()),
                        )
                        .await;
                    }
                    let _ = emit_remote_closing(
                        app,
                        Some(endpoint),
                        reason.event_reason(),
                        reason.message(),
                    );
                }
                Err(_) => {
                    let _ = emit_connection_state(
                        app,
                        "warning",
                        Some(endpoint),
                        Some("设备关闭原因格式不正确"),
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
                let _ = app.emit("wifi-status", status_event(endpoint, status));
            }
            Err(_) => {
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(endpoint),
                    Some("设备状态数据格式不正确"),
                );
            }
        },
        FrameType::StreamSample => match StreamSamplePayload::decode(frame.payload()) {
            Ok(sample) => {
                let event = stream_sample_event(endpoint, sample);
                let changed = pulse_ox_trace.changed(&event);
                if changed {
                    crate::diagnostic_log::event(
                        "DEBUG",
                        "telemetry.wifi.sample.decoded",
                        &format!(
                            "endpoint={endpoint} seq={} payload_len={} flags=0x{:02X} spo2_percent={:?} pulse_rate_bpm={:?}",
                            frame.seq(),
                            frame.payload().len(),
                            event.flags,
                            event.spo2_percent,
                            event.pulse_rate_bpm
                        ),
                    );
                }
                match app.emit("wifi-stream-sample", event) {
                    Ok(()) if changed => crate::diagnostic_log::event(
                        "DEBUG",
                        "telemetry.wifi.sample.emitted",
                        &format!("endpoint={endpoint} seq={}", frame.seq()),
                    ),
                    Ok(()) => {}
                    Err(error) => crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.wifi.sample.emit_failed",
                        &format!("endpoint={endpoint} error={error}"),
                    ),
                }
            }
            Err(error) => {
                crate::diagnostic_log::event(
                    "WARN",
                    "telemetry.wifi.sample.decode_failed",
                    &format!(
                        "endpoint={endpoint} seq={} payload_len={} error={error:?}",
                        frame.seq(),
                        frame.payload().len()
                    ),
                );
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(endpoint),
                    Some("设备实时数据格式不正确"),
                );
            }
        },
        FrameType::Targets => match TargetsPayload::decode(frame.payload()) {
            Ok(targets) => {
                let _ = app.emit("wifi-targets", targets_event(endpoint, targets));
            }
            Err(_) => {
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(endpoint),
                    Some("设备目标参数格式不正确"),
                );
            }
        },
        FrameType::LogEvent => match LogEventPayload::decode(frame.payload()) {
            Ok(log) => {
                let _ = app.emit("wifi-log-event", log_event(endpoint, log));
                if let Ok(ack) = CprFrame::new(FrameType::LogAck, frame.seq(), &[]) {
                    let _ = write_encoded_frame(writer, ack.to_device_frame()).await;
                }
            }
            Err(_) => {
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(endpoint),
                    Some("设备日志数据格式不正确"),
                );
            }
        },
        FrameType::SessionClosing => match SessionCloseReason::decode(frame.payload()) {
            Ok(reason) => {
                if let Ok(ack) = CprFrame::new(FrameType::Ack, frame.seq(), &[]) {
                    let _ = timeout(
                        Duration::from_millis(250),
                        write_encoded_frame(writer, ack.to_device_frame()),
                    )
                    .await;
                }
                let _ = emit_remote_closing(
                    app,
                    Some(endpoint),
                    reason.event_reason(),
                    reason.message(),
                );
            }
            Err(_) => {
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(endpoint),
                    Some("设备关闭原因格式不正确"),
                );
            }
        },
        _ => {}
    }
}

#[derive(Default)]
struct PulseOxSampleTrace {
    last: Option<(Option<u8>, Option<u16>)>,
    last_received: Option<std::time::Instant>,
    summary_at: Option<std::time::Instant>,
    samples: u64,
}

impl PulseOxSampleTrace {
    fn changed(&mut self, event: &TelemetryStreamSampleEvent) -> bool {
        let now = std::time::Instant::now();
        if self.last_received.is_none()
            || self
                .last_received
                .is_some_and(|last| now.duration_since(last) >= Duration::from_secs(2))
        {
            crate::diagnostic_log::record(
                "INFO",
                "telemetry.wifi.stream.receiving",
                serde_json::json!({"session_id": event.session_id, "first": self.last_received.is_none()}),
            );
        }
        self.last_received = Some(now);
        self.samples += 1;
        let start = self.summary_at.get_or_insert(now);
        if now.duration_since(*start) >= Duration::from_secs(60) {
            crate::diagnostic_log::record(
                "INFO",
                "telemetry.wifi.stream.summary",
                serde_json::json!({"session_id": event.session_id, "samples": self.samples, "elapsed_ms": now.duration_since(*start).as_millis()}),
            );
            self.samples = 0;
            self.summary_at = Some(now);
        }
        let current = (event.spo2_percent, event.pulse_rate_bpm);
        if self.last == Some(current) {
            return false;
        }
        self.last = Some(current);
        true
    }
}

async fn clear_wifi_connection(inner: &Arc<Mutex<DesktopWifiInner>>, endpoint: &str) {
    let mut inner = inner.lock().await;
    if inner.endpoint.as_deref() == Some(endpoint) {
        inner.writer = None;
        inner.endpoint = None;
        inner.reader_task = None;
    }
}

fn connected_dto_from_hello_ack(
    endpoint: &str,
    frame: &CprFrame,
) -> Result<WifiConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err("WiFi 握手收到无法识别的设备响应".to_string());
    }

    let info = HelloAckPayload::decode(frame.profile_id(), frame.payload())
        .map_err(|_| "WiFi 握手设备信息无效".to_string())?;

    Ok(WifiConnectedDto {
        endpoint: endpoint.to_string(),
        protocol_version: crate::device_protocol::protocol_version_string(),
        profile_id: info.profile_id,
        firmware: info.firmware(),
        product_number: info.product_number(),
        model: info.model,
    })
}

fn status_event(endpoint: &str, status: StatusPayload) -> TelemetryStatusEvent {
    TelemetryStatusEvent {
        session_id: format!("wifi:{endpoint}"),
        state: run_state_name(status.state),
        mode: cpr_mode_name(status.mode),
        runtime_seconds: status.runtime_seconds,
        battery_percent: status.battery_percent,
        fault_code: status.fault_code,
        charge_state: status.charge_state.as_str(),
    }
}

fn decode_status_snapshot(
    endpoint: &str,
    response: &CprFrame,
) -> Result<Option<TelemetryStatusEvent>, String> {
    // Profile 2 STATUS is forwarded as `device-frame` and decoded by the
    // infusion module. It is not the CPR status schema used by this DTO.
    if matches!(
        response.profile_id(),
        INFUSION_PROFILE_ID | crate::cpr_protocol::INJECTION_PROFILE_ID
    ) {
        return Ok(None);
    }
    let status = StatusPayload::decode(response.payload())
        .map_err(|_| "设备状态响应格式不正确".to_string())?;
    Ok(Some(status_event(endpoint, status)))
}

fn battery_details(battery: BatteryPayload) -> TelemetryBatteryDetails {
    TelemetryBatteryDetails {
        state_of_health_percent: battery.state_of_health_percent,
        cycle_count: battery.cycle_count,
        remaining_capacity_mah: battery.remaining_capacity_mah,
        full_charge_capacity_mah: battery.full_charge_capacity_mah,
    }
}

fn stream_sample_event(endpoint: &str, sample: StreamSamplePayload) -> TelemetryStreamSampleEvent {
    TelemetryStreamSampleEvent {
        session_id: format!("wifi:{endpoint}"),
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

fn targets_event(endpoint: &str, targets: TargetsPayload) -> TelemetryTargetsEvent {
    TelemetryTargetsEvent {
        session_id: format!("wifi:{endpoint}"),
        target_depth_mm: targets.target_depth_mm,
        target_rate_bpm: targets.target_rate_bpm,
        target_tidal_volume_ml: targets.target_tidal_volume_ml,
    }
}

fn log_event(endpoint: &str, log: LogEventPayload) -> TelemetryLogEvent {
    TelemetryLogEvent {
        session_id: format!("wifi:{endpoint}"),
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

pub(crate) fn historical_log(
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

pub(crate) fn history_matches(record: &HistoricalLogDto, filters: &HistoryFiltersDto) -> bool {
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

fn emit_connection_state(
    app: &AppHandle,
    state: &'static str,
    endpoint: Option<&str>,
    message: Option<&str>,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            state,
            endpoint: endpoint.map(str::to_string),
            message: message.map(str::to_string),
            reason: None,
        },
    )
    .map_err(|error| format!("无法发送 WiFi 连接事件：{error}"))
}

fn emit_remote_disconnect(
    app: &AppHandle,
    endpoint: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            state: "disconnected",
            endpoint: endpoint.map(str::to_string),
            message: Some(message.to_string()),
            reason: Some(reason),
        },
    )
    .map_err(|error| format!("无法发送 WiFi 断开事件：{error}"))
}

fn emit_remote_closing(
    app: &AppHandle,
    endpoint: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            state: "closing",
            endpoint: endpoint.map(str::to_string),
            message: Some(message.to_string()),
            reason: Some(reason),
        },
    )
    .map_err(|error| format!("无法发送 WiFi 关闭事件：{error}"))
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt, duplex},
        net::{TcpListener, TcpStream},
        time::timeout,
    };

    use super::{
        CPR_PROFILE_ID, CprFrame, DEVICE_READ_HEALTH_CHECK_INTERVAL, DesktopWifiSession, Duration,
        ErrorKind, FrameType, HistoryFiltersDto, INFUSION_PROFILE_ID, Ipv4Addr, Ipv4Interface,
        LOG_QUERY_TIMEOUT_MS, PulseOxSampleTrace, REQUEST_SEQ_MAX, REQUEST_SEQ_MIN,
        RESPONSE_TIMEOUT_MS, SocketAddr, TelemetryStreamSampleEvent, TrustedWifiDeviceRecord,
        WifiConnectedDto, broadcast, decode_status_snapshot, encode_wifi_envelope, io,
        lan_device_from_probe, lan_discovery_candidates, probe_device_identity, probe_lan_device,
        probe_wifi_auth_result, shutdown_write_half, take_request_seq, trusted_identity_matches,
        trusted_presence_saved_endpoint, validate_history_filters, wait_for_response,
        wait_for_response_with_timeout, wifi_auth_result, wifi_connect_error,
    };

    #[test]
    fn failed_write_wakes_reader_without_peer_eof() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let client = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (_peer, _) = listener.accept().await.unwrap();
            let (_reader, stream) = client.into_split();
            let writer = std::sync::Arc::new(super::WifiWriter::new(stream));
            writer.stream.lock().await.shutdown().await.unwrap();
            let frame = CprFrame::new(FrameType::GetStatus, 1, &[]).unwrap();
            assert!(
                super::write_encoded_frame(&writer, frame.to_device_frame())
                    .await
                    .is_err()
            );
            // A quiet reader has neither bytes nor EOF. The write failure must
            // still terminate it, including a notification sent before the read.
            let (mut quiet, _keep_open) = tokio::io::duplex(16);
            let mut buf = [0; 16];
            let error = timeout(
                Duration::from_millis(100),
                super::read_or_write_failure(&mut quiet, &writer, &mut buf),
            )
            .await
            .unwrap()
            .unwrap_err();
            assert_eq!(error.kind(), ErrorKind::BrokenPipe);
        });
    }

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
            decode_status_snapshot("192.168.1.10:18080", &frame)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn newer_history_request_cancels_older_generations() {
        let session = DesktopWifiSession::default();

        session.begin_history_request(8);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(7);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(9);
        assert!(!session.history_request_is_current(8));
        assert!(session.history_request_is_current(9));
    }

    #[test]
    fn profile_two_history_filters_accept_only_infusion_catalog_over_wifi() {
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(1),
                    event_code: Some(0x0109),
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
    fn shutdown_write_half_sends_eof_before_dropping_the_stream() {
        tauri::async_runtime::block_on(async {
            let (mut writer, mut peer) = duplex(16);

            shutdown_write_half(&mut writer).await.unwrap();
            let mut byte = [0u8; 1];
            let peer_read = timeout(Duration::from_secs(1), peer.read(&mut byte))
                .await
                .unwrap()
                .unwrap();

            assert_eq!(peer_read, 0);
        });
    }

    #[test]
    fn lan_probe_tries_all_profiles_on_one_tcp_connection() {
        for (profile_id, model) in [(1, "TS-3003E"), (2, "TS-1003AH"), (3, "TS-1002CH")] {
            tauri::async_runtime::block_on(async {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                    let mut probes = [0u8; 90];
                    socket.read_exact(&mut probes).await.unwrap();

                    let mut parser = crate::wifi_envelope::WifiEnvelopeParser::new();
                    let profiles = parser
                        .push_bytes(&probes)
                        .into_iter()
                        .map(|decoded| {
                            let frame = CprFrame::try_from(&decoded.unwrap()).unwrap();
                            assert_eq!(frame.frame_type(), FrameType::Hello);
                            frame.profile_id()
                        })
                        .collect::<Vec<_>>();
                    assert_eq!(profiles, vec![1, 2, 3]);

                    let mut payload = vec![0, 1, 0, model.len() as u8, 8];
                    payload.extend_from_slice(model.as_bytes());
                    payload.extend_from_slice(b"20260001");
                    let response = CprFrame::new_for_profile(
                        profile_id,
                        FrameType::HelloAck,
                        REQUEST_SEQ_MIN,
                        &payload,
                    )
                    .unwrap();
                    socket
                        .write_all(&crate::wifi_envelope::encode_wifi_envelope(
                            &response.encode(),
                        ))
                        .await
                        .unwrap();
                });

                let connected = probe_lan_device(addr, Duration::from_secs(1))
                    .await
                    .unwrap();
                assert_eq!(connected.profile_id, profile_id);
                assert_eq!(
                    connected.product_number.as_deref(),
                    Some(format!("{model}20260001").as_str())
                );
                server.await.unwrap();
            });
        }
    }

    #[test]
    fn trusted_presence_recovers_after_device_closes_first_post_disconnect_probe() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (first, _) = listener.accept().await.unwrap();
                drop(first);
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                socket.read_exact(&mut probes).await.unwrap();
                let response = CprFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(&crate::wifi_envelope::encode_wifi_envelope(
                        &response.encode(),
                    ))
                    .await
                    .unwrap();
            });
            let connected = super::probe_presence_device(addr).await.unwrap();
            assert_eq!(connected.model, "TS-1003AH");
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn lan_probe_waits_for_cold_connection_before_starting_hello_timeout() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                socket.read_exact(&mut probes).await.unwrap();
                let response = CprFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(&crate::wifi_envelope::encode_wifi_envelope(
                        &response.encode(),
                    ))
                    .await
                    .unwrap();
            });
            let connected = super::probe_lan_device_with_connect(
                addr,
                Duration::from_millis(super::TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
                async {
                    // 首次地址解析/重传超过旧的 350 ms，设备仍应被发现。
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    super::TcpStream::connect(addr).await
                },
            )
            .await
            .unwrap();
            assert_eq!(connected.profile_id, INFUSION_PROFILE_ID);
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn lan_probe_retries_lost_hello_and_preserves_split_reply() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                // 模拟模组已接受 TCP，但固件尚未登记 seed，首轮 Hello 丢失。
                socket.read_exact(&mut probes).await.unwrap();
                socket.read_exact(&mut probes).await.unwrap();
                let response = CprFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                let encoded = crate::wifi_envelope::encode_wifi_envelope(&response.encode());
                socket.write_all(&encoded[..8]).await.unwrap();
                // 半帧跨越下一轮重试边界，必须继续使用同一个解码器。
                socket.read_exact(&mut probes).await.unwrap();
                socket.write_all(&encoded[8..]).await.unwrap();
            });
            let connected = probe_lan_device(addr, Duration::from_secs(1))
                .await
                .unwrap();
            assert_eq!(connected.profile_id, INFUSION_PROFILE_ID);
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn known_pump_profile_retries_hello_on_the_same_socket() {
        tauri::async_runtime::block_on(async {
            for profile_id in [
                INFUSION_PROFILE_ID,
                crate::cpr_protocol::INJECTION_PROFILE_ID,
            ] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut hello = [0u8; 30];
                    socket.read_exact(&mut hello).await.unwrap(); // before SocketSeed
                    let first = hello;
                    socket.read_exact(&mut hello).await.unwrap();
                    assert_eq!(hello, first); // same profile and sequence on retry
                    let model = if profile_id == 3 {
                        b"TS-1002CH"
                    } else {
                        b"TS-1003AH"
                    };
                    let mut payload = vec![1, 0, 0, 9, 0];
                    payload.extend_from_slice(model);
                    let response = CprFrame::new_for_profile(
                        profile_id,
                        FrameType::HelloAck,
                        REQUEST_SEQ_MIN,
                        &payload,
                    )
                    .unwrap();
                    let encoded = encode_wifi_envelope(&response.encode());
                    socket.write_all(&encoded[..8]).await.unwrap();
                    socket.read_exact(&mut hello).await.unwrap();
                    assert_eq!(hello, first);
                    socket.write_all(&encoded[8..]).await.unwrap();
                });
                let mut socket = TcpStream::connect(addr).await.unwrap();
                let connected =
                    probe_device_identity(&mut socket, &addr.to_string(), &[profile_id])
                        .await
                        .unwrap();
                assert_eq!(connected.profile_id, profile_id);
                assert_eq!(
                    connected.model,
                    if profile_id == 3 {
                        "TS-1002CH"
                    } else {
                        "TS-1003AH"
                    }
                );
                server.await.unwrap();
            }
        });
    }

    #[test]
    fn known_profile_rejects_a_different_hello_profile() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut hello = [0u8; 30];
                socket.read_exact(&mut hello).await.unwrap();
                let response = CprFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(&encode_wifi_envelope(&response.encode()))
                    .await
                    .unwrap();
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let error = probe_device_identity(&mut socket, &addr.to_string(), &[3])
                .await
                .unwrap_err();
            assert_eq!(error, "WiFi 握手设备协议类型不匹配");
            server.await.unwrap();
        });
    }

    /// 固件 `WDG_LOG_QUERY_GRACE_MS = 3000`：日志查询走 Task_Log 委托并访问日志存储，
    /// 允许跑到 3 s。客户端超时必须比它长，否则设备还在正常应答就被判成读取失败。
    #[test]
    fn log_queries_outlast_the_firmware_watchdog_grace() {
        const FIRMWARE_LOG_QUERY_GRACE: Duration = Duration::from_secs(3);

        assert!(Duration::from_millis(LOG_QUERY_TIMEOUT_MS) > FIRMWARE_LOG_QUERY_GRACE);
        assert!(
            Duration::from_millis(RESPONSE_TIMEOUT_MS)
                < Duration::from_millis(LOG_QUERY_TIMEOUT_MS)
        );
        assert!(DEVICE_READ_HEALTH_CHECK_INTERVAL > Duration::from_millis(LOG_QUERY_TIMEOUT_MS));
    }

    #[test]
    fn request_sequence_stays_in_the_client_half_of_the_sequence_space() {
        let mut next = REQUEST_SEQ_MIN;

        for expected in REQUEST_SEQ_MIN..=REQUEST_SEQ_MAX {
            assert_eq!(take_request_seq(&mut next), expected);
        }
        assert_eq!(take_request_seq(&mut next), REQUEST_SEQ_MIN);
    }

    #[test]
    fn request_sequence_recovers_from_an_invalid_saved_value() {
        let mut next = 0xE1;

        assert_eq!(take_request_seq(&mut next), REQUEST_SEQ_MAX);
        assert_eq!(take_request_seq(&mut next), REQUEST_SEQ_MIN);
    }

    #[test]
    fn wifi_auth_result_accepts_only_the_success_code() {
        assert!(wifi_auth_result(&[0]).is_ok());
        assert!(wifi_auth_result(&[1]).unwrap_err().contains("配对码错误"));
        assert!(wifi_auth_result(&[2]).unwrap_err().contains("30 秒"));
        assert!(wifi_auth_result(&[3]).unwrap_err().contains("认证"));
        assert!(wifi_auth_result(&[]).is_err());
    }

    #[test]
    fn trusted_wifi_forgets_only_an_explicitly_wrong_pin() {
        assert!(
            probe_wifi_auth_result(&[1])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[2])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[3])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
    }

    #[test]
    fn response_wait_ignores_high_half_async_frame_before_direct_response() {
        tauri::async_runtime::block_on(async {
            let (responses, _) = broadcast::channel(4);
            let mut receiver = responses.subscribe();
            let async_status = CprFrame::new(FrameType::Status, 0x80, &[0x80])
                .unwrap()
                .to_device_frame();
            let direct_status = CprFrame::new(FrameType::Status, REQUEST_SEQ_MIN, &[0x01])
                .unwrap()
                .to_device_frame();
            responses.send(async_status).unwrap();
            responses.send(direct_status).unwrap();

            let response = wait_for_response(
                &mut receiver,
                crate::cpr_protocol::CPR_PROFILE_ID,
                REQUEST_SEQ_MIN,
                &[FrameType::Status],
            )
            .await
            .unwrap();

            assert_eq!(response.seq(), REQUEST_SEQ_MIN);
        });
    }

    #[test]
    fn log_query_device_errors_finish_without_waiting_for_timeout() {
        for rejected in [FrameType::LogDayRequest, FrameType::LogStorageRequest] {
            tauri::async_runtime::block_on(async {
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

                let error = wait_for_response_with_timeout(
                    &mut receiver,
                    INFUSION_PROFILE_ID,
                    7,
                    &[FrameType::LogDay, FrameType::LogStorage],
                    50,
                )
                .await
                .unwrap_err();

                assert!(error.contains(&format!("request_opcode=0x{:02X}", rejected as u8)));
            });
        }
    }

    #[test]
    fn wifi_connect_error_reports_unreachable_address_without_guessing_isolation() {
        let error = io::Error::from(ErrorKind::HostUnreachable);

        assert_eq!(
            wifi_connect_error(&error),
            "电脑无法连接设备上报的 Wi-Fi 地址，请确认设备当前的 IP 地址和联网状态"
        );
    }

    #[test]
    fn wifi_connect_error_hides_raw_operating_system_details() {
        let error = io::Error::other("Host is down (os error 64)");

        assert_eq!(
            wifi_connect_error(&error),
            "无法连接 WiFi 设备，请确认电脑和设备位于同一局域网"
        );
    }

    #[test]
    fn lan_discovery_excludes_tunnels_and_link_local_interfaces() {
        let interfaces = [
            Ipv4Interface {
                id: "utun7|198.18.0.1".into(),
                name: "utun7".into(),
                address: Ipv4Addr::new(198, 18, 0, 1),
                prefix_length: 16,
                broadcast_address: Ipv4Addr::new(198, 18, 255, 255),
                is_default: true,
            },
            Ipv4Interface {
                id: "en1|169.254.1.2".into(),
                name: "en1".into(),
                address: Ipv4Addr::new(169, 254, 1, 2),
                prefix_length: 16,
                broadcast_address: Ipv4Addr::new(169, 254, 255, 255),
                is_default: false,
            },
            Ipv4Interface {
                id: "en0|192.168.1.10".into(),
                name: "en0".into(),
                address: Ipv4Addr::new(192, 168, 1, 10),
                prefix_length: 24,
                broadcast_address: Ipv4Addr::new(192, 168, 1, 255),
                is_default: false,
            },
        ];
        let candidates = lan_discovery_candidates(&interfaces, 18080, None);
        assert_eq!(candidates.len(), 253);
        assert!(candidates.contains(&"192.168.1.121:18080".parse().unwrap()));
        assert!(candidates.iter().all(|addr| match addr.ip() {
            std::net::IpAddr::V4(ip) => ip.octets()[..3] == [192, 168, 1],
            _ => false,
        }));
    }

    #[test]
    fn trusted_discovery_scans_only_the_local_24_on_a_wide_network() {
        let interface = Ipv4Interface {
            id: "en0|10.8.4.20".to_string(),
            name: "en0".to_string(),
            address: Ipv4Addr::new(10, 8, 4, 20),
            prefix_length: 16,
            broadcast_address: Ipv4Addr::new(10, 8, 255, 255),
            is_default: true,
        };
        let saved = SocketAddr::from((Ipv4Addr::new(10, 8, 4, 44), 18_080));

        let candidates = lan_discovery_candidates(
            std::slice::from_ref(&interface),
            18_080,
            match saved.ip() {
                std::net::IpAddr::V4(ip) => Some(ip),
                std::net::IpAddr::V6(_) => None,
            },
        );

        assert_eq!(
            (
                candidates.len(),
                candidates.iter().all(|candidate| match candidate.ip() {
                    std::net::IpAddr::V4(ip) => ip.octets()[..3] == [10, 8, 4],
                    std::net::IpAddr::V6(_) => false,
                }),
                candidates.contains(&saved),
                candidates.contains(&SocketAddr::from((interface.address, 18_080))),
            ),
            (252, true, false, false)
        );
    }

    #[test]
    fn trusted_auth_ignores_a_response_for_another_profile() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                for (profile, payload) in [(1, [1]), (3, [0])] {
                    let frame =
                        CprFrame::new_for_profile(profile, FrameType::AuthResult, 2, &payload)
                            .unwrap();
                    socket
                        .write_all(&encode_wifi_envelope(&frame.encode()))
                        .await
                        .unwrap();
                }
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let frame = tokio::time::timeout(
                Duration::from_secs(1),
                super::read_probe_response(
                    &mut socket,
                    3,
                    2,
                    FrameType::AuthResult,
                    "test read failed",
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!((frame.profile_id(), frame.payload()), (3, &[0][..]));
            server.await.unwrap();
        });
    }

    #[test]
    fn explicit_profile_does_not_accept_a_different_device() {
        tauri::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 256];
                let mut parser = crate::wifi_envelope::WifiEnvelopeParser::new();
                loop {
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0);
                    if let Some(decoded) = parser.push_bytes(&buf[..n]).into_iter().next() {
                        let request = CprFrame::try_from(&decoded.unwrap()).unwrap();
                        assert_eq!(request.profile_id(), 1);
                        let mut payload = vec![1, 0, 0, 9, 0];
                        payload.extend_from_slice(b"TS-1002CH");
                        let frame = CprFrame::new_for_profile(
                            3,
                            FrameType::HelloAck,
                            request.seq(),
                            &payload,
                        )
                        .unwrap();
                        socket
                            .write_all(&encode_wifi_envelope(&frame.encode()))
                            .await
                            .unwrap();
                        return;
                    }
                }
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let result = super::probe_device_identity(&mut socket, &addr.to_string(), &[1]).await;
            assert!(result.unwrap_err().contains("协议类型不匹配"));
            server.await.unwrap();
        });
    }

    #[test]
    fn missing_or_invalid_profile_is_rejected_before_connecting() {
        tauri::async_runtime::block_on(async {
            for profile_id in [None, Some(0), Some(4)] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let record = TrustedWifiDeviceRecord {
                    device_id: "TS-1002CH".into(),
                    advertised_name: "TS-1002CH".into(),
                    alias: "test".into(),
                    endpoint: addr.to_string(),
                    product_number: None,
                    profile_id,
                    last_connected_at: String::new(),
                    trusted: true,
                };
                assert!(super::require_wifi_profile(profile_id).is_err());
                let result =
                    super::probe_trusted_device(addr, &record, "123456", Duration::from_secs(1))
                        .await;
                assert!(result.unwrap_err().contains("协议类型"));
                assert!(
                    tokio::time::timeout(Duration::from_millis(30), listener.accept())
                        .await
                        .is_err()
                );
                let wrong_device = WifiConnectedDto {
                    model: "TS-1003AH".into(),
                    endpoint: addr.to_string(),
                    protocol_version: "1.0".into(),
                    profile_id: 2,
                    firmware: "1.0.0".into(),
                    product_number: None,
                };
                assert!(!trusted_identity_matches(&record, &wrong_device));
            }
            for profile in [1, 2, 3] {
                assert_eq!(super::require_wifi_profile(Some(profile)).unwrap(), profile);
            }
        });
    }

    #[test]
    fn trusted_explicit_profile_identifies_then_authenticates_each_device_profile() {
        tauri::async_runtime::block_on(async {
            for (profile_id, model) in [(1, "TS-3003E"), (3, "TS-1002CH")] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut parser = crate::wifi_envelope::WifiEnvelopeParser::new();
                    let mut buf = [0u8; 256];
                    loop {
                        let n = socket.read(&mut buf).await.unwrap();
                        if n == 0 {
                            break;
                        }
                        for decoded in parser.push_bytes(&buf[..n]) {
                            let frame = CprFrame::try_from(&decoded.unwrap()).unwrap();
                            if frame.profile_id() != profile_id {
                                continue;
                            }
                            let response = match frame.frame_type() {
                                FrameType::Hello => {
                                    let mut payload = vec![1, 0, 0, model.len() as u8, 0];
                                    payload.extend_from_slice(model.as_bytes());
                                    CprFrame::new_for_profile(
                                        profile_id,
                                        FrameType::HelloAck,
                                        frame.seq(),
                                        &payload,
                                    )
                                    .unwrap()
                                }
                                FrameType::AuthRequest => {
                                    assert_eq!(frame.payload(), b"123456");
                                    CprFrame::new_for_profile(
                                        profile_id,
                                        FrameType::AuthResult,
                                        frame.seq(),
                                        &[0],
                                    )
                                    .unwrap()
                                }
                                other => panic!("unexpected frame: {other:?}"),
                            };
                            socket
                                .write_all(&encode_wifi_envelope(&response.encode()))
                                .await
                                .unwrap();
                            if frame.frame_type() == FrameType::AuthRequest {
                                return;
                            }
                        }
                    }
                });
                let record = TrustedWifiDeviceRecord {
                    device_id: model.to_owned(),
                    advertised_name: model.to_owned(),
                    alias: model.to_owned(),
                    endpoint: addr.to_string(),
                    product_number: None,
                    profile_id: Some(profile_id),
                    last_connected_at: String::new(),
                    trusted: true,
                };
                let result =
                    super::probe_trusted_device(addr, &record, "123456", Duration::from_secs(1))
                        .await;
                server.await.unwrap();
                let (_, _, connected) = result.unwrap();
                assert_eq!(connected.profile_id, profile_id);
            }
        });
    }

    #[test]
    fn trusted_identity_rejects_a_different_product_number() {
        let record = TrustedWifiDeviceRecord {
            device_id: "TS-3003E00000001".to_string(),
            advertised_name: "TS-3003E00000001".to_string(),
            alias: "急救室设备".to_string(),
            endpoint: "192.168.4.44:18080".to_string(),
            product_number: Some("TS-3003E00000001".to_string()),
            profile_id: Some(1),
            last_connected_at: "2026-08-15T15:30:00.000Z".to_string(),
            trusted: true,
        };
        let connected = WifiConnectedDto {
            model: "TS-3003E".to_string(),
            endpoint: "192.168.4.91:18080".to_string(),
            protocol_version: "1.0".to_string(),
            profile_id: 1,
            firmware: "1.0.0".to_string(),
            product_number: Some("TS-3003E00000002".to_string()),
        };

        assert!(!trusted_identity_matches(&record, &connected));
    }

    #[test]
    fn unnumbered_trusted_presence_probes_the_saved_endpoint() {
        let record = TrustedWifiDeviceRecord {
            device_id: "192.168.1.181:18080".to_string(),
            advertised_name: "TS-3003E".to_string(),
            alias: "Training Room".to_string(),
            endpoint: "192.168.1.181:18080".to_string(),
            product_number: None,
            profile_id: Some(1),
            last_connected_at: "2026-08-25T07:08:27.011Z".to_string(),
            trusted: true,
        };
        let connected = WifiConnectedDto {
            model: "TS-3003E".to_string(),
            endpoint: record.endpoint.clone(),
            protocol_version: "1.0".to_string(),
            profile_id: 1,
            firmware: "1.0.0".to_string(),
            product_number: None,
        };

        assert_eq!(
            trusted_presence_saved_endpoint(&record),
            Some("192.168.1.181:18080".parse().unwrap())
        );
        assert!(trusted_identity_matches(&record, &connected));
    }

    #[test]
    fn lan_scan_does_not_inherit_trust_for_unnumbered_device_by_endpoint() {
        let trusted = vec![TrustedWifiDeviceRecord {
            device_id: "TSYD Device 01".to_string(),
            advertised_name: "TSYD Device 01".to_string(),
            alias: "Training Room".to_string(),
            endpoint: "172.20.10.3:18080".to_string(),
            product_number: None,
            profile_id: Some(2),
            last_connected_at: "2026-08-22T00:00:00Z".to_string(),
            trusted: true,
        }];
        let device = lan_device_from_probe(
            WifiConnectedDto {
                model: "TS-3003E".to_string(),
                endpoint: "172.20.10.3:18080".to_string(),
                protocol_version: "V1.0".to_string(),
                profile_id: 2,
                firmware: "V1.0.0".to_string(),
                product_number: None,
            },
            &trusted,
        );

        assert_eq!(device.device_id, "172.20.10.3:18080");
        assert_eq!(device.advertised_name, "TS-3003E");
        assert!(device.alias.is_none());
        assert!(!device.trusted);
    }

    #[test]
    fn lan_scan_keeps_unnumbered_untrusted_device_by_endpoint() {
        let device = lan_device_from_probe(
            WifiConnectedDto {
                model: "TS-1003BH".to_string(),
                endpoint: "192.168.1.25:18080".to_string(),
                protocol_version: "V1.0".to_string(),
                profile_id: 2,
                firmware: "V1.0.0".to_string(),
                product_number: None,
            },
            &[],
        );

        assert_eq!(device.device_id, "192.168.1.25:18080");
        assert_eq!(device.advertised_name, "TS-1003BH");
        assert_eq!(device.model, "TS-1003BH");
        assert!(!device.trusted);
        assert!(device.alias.is_none());
    }

    #[test]
    fn pulse_ox_trace_logs_only_value_transitions() {
        let mut trace = PulseOxSampleTrace::default();
        let sample = TelemetryStreamSampleEvent {
            session_id: "wifi:172.20.10.3:18080".to_string(),
            depth_mm: None,
            rate_bpm: None,
            tidal_volume_ml: None,
            etco2_mmhg: None,
            respiration_rate_bpm: None,
            spo2_percent: Some(98),
            pulse_rate_bpm: Some(72),
            flags: 0x30,
        };

        assert!(trace.changed(&sample));
        assert!(!trace.changed(&sample));
    }
}
