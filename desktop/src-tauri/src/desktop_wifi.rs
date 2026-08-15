use std::{
    collections::HashMap,
    io::{self, ErrorKind},
    net::SocketAddr,
    sync::Arc,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, tcp::OwnedWriteHalf},
    sync::{Mutex, broadcast},
    time::timeout,
};
use zeroize::Zeroizing;

use crate::{
    cpr_protocol::{
        CPR_PROFILE_ID, CprFrame, CprMode, DeviceRunState, FrameType, HelloAckPayload,
        LogDayPayload, LogEventPayload, LogLevel, StatusPayload, StoredLogPayload,
        StreamSamplePayload, TargetsPayload,
    },
    device_protocol::{DeviceFrame, DeviceFrameEvent},
    wifi_envelope::{WifiEnvelopeParser, encode_wifi_envelope},
};

const TCP_CONNECT_TIMEOUT_MS: u64 = 3_000;
const RESPONSE_TIMEOUT_MS: u64 = 1_500;
const HISTORY_LOG_LIMIT_MAX: usize = 200;
const REQUEST_SEQ_MIN: u8 = 0x01;
const REQUEST_SEQ_MAX: u8 = 0x7F;

fn take_request_seq(next_seq: &mut u8) -> u8 {
    let seq = (*next_seq).clamp(REQUEST_SEQ_MIN, REQUEST_SEQ_MAX);
    *next_seq = if seq == REQUEST_SEQ_MAX {
        REQUEST_SEQ_MIN
    } else {
        seq + 1
    };
    seq
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectRequest {
    host: String,
    port: u16,
}

impl WifiConnectRequest {
    pub(crate) fn new(host: String, port: u16) -> Self {
        Self { host, port }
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
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WifiConnectionStateEvent {
    state: &'static str,
    endpoint: Option<String>,
    message: Option<String>,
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

pub struct DesktopWifiState {
    sessions: Mutex<HashMap<String, Arc<DesktopWifiSession>>>,
    pending_onboarding_handoffs: Mutex<HashMap<String, WifiConnectedDto>>,
}

impl Default for DesktopWifiState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            pending_onboarding_handoffs: Mutex::new(HashMap::new()),
        }
    }
}

impl DesktopWifiState {
    async fn connect(
        &self,
        app: AppHandle,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let endpoint = endpoint(&request)?;
        let handoff = self
            .pending_onboarding_handoffs
            .lock()
            .await
            .remove(&endpoint);
        if let Some(connected) = handoff {
            let session = self.sessions.lock().await.get(&endpoint).cloned();
            if let Some(session) = session
                && session.is_connected(&endpoint).await
            {
                return Ok(connected);
            }
        }
        let previous = self.sessions.lock().await.remove(&endpoint);
        if let Some(previous) = previous {
            previous.disconnect(app.clone()).await?;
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

    pub(crate) async fn connect_onboarding(
        &self,
        app: AppHandle,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let endpoint = endpoint(&request)?;
        self.pending_onboarding_handoffs
            .lock()
            .await
            .remove(&endpoint);
        let previous = self.sessions.lock().await.remove(&endpoint);
        if let Some(previous) = previous {
            previous.disconnect(app.clone()).await?;
        }

        let session = Arc::new(DesktopWifiSession::default());
        let connected = match session.connect(app, request).await {
            Ok(connected) => connected,
            Err(error) => {
                let _ = session.disconnect_inner().await;
                return Err(error);
            }
        };
        self.sessions.lock().await.insert(endpoint.clone(), session);
        self.pending_onboarding_handoffs
            .lock()
            .await
            .insert(endpoint, connected.clone());
        Ok(connected)
    }

    pub(crate) async fn disconnect(&self, app: AppHandle, endpoint: &str) -> Result<(), String> {
        self.pending_onboarding_handoffs
            .lock()
            .await
            .remove(endpoint);
        let session = self.sessions.lock().await.remove(endpoint);
        if let Some(session) = session {
            session.disconnect(app).await?;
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
        let _ = wait_for_response(&mut responses, frame.seq(), &[FrameType::Ack]).await?;
        Ok(())
    }

    async fn get_status(&self, endpoint: &str) -> Result<TelemetryStatusEvent, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(endpoint)
            .cloned()
            .ok_or_else(|| "WiFi 设备会话不存在".to_string())?;
        session.get_status(endpoint).await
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
}

struct DesktopWifiSession {
    inner: Arc<Mutex<DesktopWifiInner>>,
    responses: broadcast::Sender<DeviceFrame>,
    operation: Mutex<()>,
}

struct DesktopWifiInner {
    writer: Option<Arc<Mutex<OwnedWriteHalf>>>,
    reader_task: Option<JoinHandle<()>>,
    endpoint: Option<String>,
    seq: u8,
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
            })),
            responses,
            operation: Mutex::new(()),
        }
    }
}

impl DesktopWifiSession {
    async fn connect(
        &self,
        app: AppHandle,
        request: WifiConnectRequest,
    ) -> Result<WifiConnectedDto, String> {
        let endpoint = endpoint(&request)?;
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
        let stream = timeout(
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

        let (reader, writer) = stream.into_split();
        let writer = Arc::new(Mutex::new(writer));
        let reader_task = spawn_reader(
            app.clone(),
            endpoint.clone(),
            reader,
            writer.clone(),
            self.responses.clone(),
            self.inner.clone(),
        );

        {
            let mut inner = self.inner.lock().await;
            inner.writer = Some(writer);
            inner.reader_task = Some(reader_task);
            inner.endpoint = Some(endpoint.clone());
            inner.seq = REQUEST_SEQ_MIN;
        }

        let mut responses = self.responses.subscribe();
        let hello = self
            .write_command(FrameType::Hello)
            .await
            .map_err(|raw_error| {
                crate::diagnostic_log::event(
                    "ERROR",
                    "telemetry.hello.write_failed",
                    &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                );
                raw_error
            })?;
        crate::diagnostic_log::event(
            "DEBUG",
            "telemetry.hello.sent",
            &format!("endpoint={endpoint} seq={}", hello.seq()),
        );
        let frame = wait_for_response(&mut responses, hello.seq(), &[FrameType::HelloAck])
            .await
            .map_err(|raw_error| {
                crate::diagnostic_log::event(
                    "ERROR",
                    "telemetry.hello.response_failed",
                    &format!(
                        "endpoint={endpoint} seq={} raw_error={raw_error:?}",
                        hello.seq()
                    ),
                );
                raw_error
            })?;
        let connected = connected_dto_from_hello_ack(&endpoint, &frame).map_err(|raw_error| {
            crate::diagnostic_log::event(
                "ERROR",
                "telemetry.hello.decode_failed",
                &format!(
                    "endpoint={endpoint} seq={} raw_error={raw_error:?}",
                    hello.seq()
                ),
            );
            raw_error
        })?;
        crate::diagnostic_log::event(
            "INFO",
            "telemetry.hello.succeeded",
            &format!(
                "endpoint={endpoint} seq={} total_elapsed_ms={}",
                hello.seq(),
                started_at.elapsed().as_millis()
            ),
        );
        emit_connection_state(&app, "connected", Some(&endpoint), None)?;
        Ok(connected)
    }

    async fn is_connected(&self, endpoint: &str) -> bool {
        self.inner
            .lock()
            .await
            .endpoint
            .as_deref()
            .is_some_and(|current| current == endpoint)
    }

    async fn disconnect(&self, app: AppHandle) -> Result<(), String> {
        if let Some(endpoint) = self.disconnect_inner().await {
            emit_connection_state(&app, "disconnected", Some(&endpoint), None)?;
        }
        Ok(())
    }

    async fn disconnect_inner(&self) -> Option<String> {
        let (task, endpoint) = {
            let mut inner = self.inner.lock().await;
            inner.writer = None;
            inner
                .endpoint
                .take()
                .map(|endpoint| {
                    let task = inner.reader_task.take();
                    (task, endpoint)
                })
                .unwrap_or((inner.reader_task.take(), String::new()))
        };
        if let Some(task) = task {
            task.abort();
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
        let (writer, seq) = {
            let mut inner = self.inner.lock().await;
            let writer = inner
                .writer
                .as_ref()
                .cloned()
                .ok_or_else(|| "WiFi 未连接".to_string())?;
            let seq = take_request_seq(&mut inner.seq);
            (writer, seq)
        };

        let mut frame = CprFrame::new(frame_type, seq, payload)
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
        let mut responses = self.responses.subscribe();
        let mut frame = self.write_frame(frame_type, payload).await?;
        let seq = frame.seq();
        frame.zeroize_payload();
        wait_for_response(&mut responses, seq, expected).await
    }

    async fn get_status(&self, endpoint: &str) -> Result<TelemetryStatusEvent, String> {
        let _operation = self.operation.lock().await;
        let response = self
            .request(FrameType::GetStatus, &[], &[FrameType::Status])
            .await?;
        let status = StatusPayload::decode(response.payload())
            .map_err(|_| "设备状态响应格式不正确".to_string())?;
        Ok(status_event(endpoint, status))
    }

    async fn load_history(&self, limit: usize) -> Result<Vec<HistoricalLogDto>, String> {
        let _operation = self.operation.lock().await;
        let limit = limit.min(HISTORY_LOG_LIMIT_MAX);
        let mut logs = Vec::with_capacity(limit);
        let mut day_index = 0u16;
        let mut total_days = u16::MAX;

        while logs.len() < limit && day_index < total_days {
            let response = self
                .request(
                    FrameType::LogDayRequest,
                    &day_index.to_le_bytes(),
                    &[FrameType::LogDay],
                )
                .await?;
            let day = LogDayPayload::decode(response.payload())
                .map_err(|_| "设备日志日期响应格式不正确".to_string())?;
            total_days = day.total_days;
            if !day.valid {
                break;
            }

            for record_index in (0..day.record_count).rev() {
                if logs.len() >= limit {
                    break;
                }
                let mut request = [0u8; 8];
                request[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                request[4..].copy_from_slice(&record_index.to_le_bytes());
                let response = self
                    .request(
                        FrameType::StoredLogRequest,
                        &request,
                        &[FrameType::StoredLog],
                    )
                    .await?;
                let record = StoredLogPayload::decode(response.payload())
                    .map_err(|_| "设备历史日志响应格式不正确".to_string())?;
                logs.push(historical_log(day.date_yyyymmdd, record_index, record));
            }
            day_index = day_index.saturating_add(1);
        }

        Ok(logs)
    }
}

#[tauri::command]
pub async fn wifi_connect(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    request: WifiConnectRequest,
) -> Result<WifiConnectedDto, String> {
    state.connect(app, request).await
}

#[tauri::command]
pub async fn wifi_disconnect(
    app: AppHandle,
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
) -> Result<(), String> {
    state.disconnect(app, &request.endpoint).await
}

#[tauri::command]
pub async fn wifi_start_stream(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
) -> Result<(), String> {
    state
        .write_command(&request.endpoint, FrameType::StartStream)
        .await
}

#[tauri::command]
pub async fn wifi_get_status(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
) -> Result<TelemetryStatusEvent, String> {
    state.get_status(&request.endpoint).await
}

#[tauri::command]
pub async fn wifi_load_history(
    state: State<'_, DesktopWifiState>,
    request: WifiHistoryRequest,
) -> Result<Vec<HistoricalLogDto>, String> {
    state.load_history(&request.endpoint, request.limit).await
}

#[tauri::command]
pub async fn wifi_stop_stream(
    state: State<'_, DesktopWifiState>,
    request: WifiSessionRequest,
) -> Result<(), String> {
    state
        .write_command(&request.endpoint, FrameType::StopStream)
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

fn wifi_connect_error(error: &io::Error) -> String {
    match error.kind() {
        ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => {
            "电脑无法访问设备，请关闭路由器的访客网络或 AP/客户端隔离".to_string()
        }
        ErrorKind::ConnectionRefused => "设备 WiFi 服务尚未就绪，请稍后重试".to_string(),
        _ => "无法连接 WiFi 设备，请确认电脑和设备位于同一局域网".to_string(),
    }
}

fn spawn_reader(
    app: AppHandle,
    endpoint: String,
    mut reader: tokio::net::tcp::OwnedReadHalf,
    writer: Arc<Mutex<OwnedWriteHalf>>,
    responses: broadcast::Sender<DeviceFrame>,
    inner: Arc<Mutex<DesktopWifiInner>>,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut parser = WifiEnvelopeParser::new();
        let mut pulse_ox_trace = PulseOxSampleTrace::default();
        let mut buf = [0u8; 256];

        loop {
            match reader.read(&mut buf).await {
                Ok(0) => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "telemetry.tcp.eof",
                        &format!("endpoint={endpoint} reason=peer_closed"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_connection_state(&app, "disconnected", Some(&endpoint), None);
                    return;
                }
                Ok(read_len) => {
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
                Err(raw_error) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "telemetry.tcp.reader_failed",
                        &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_connection_state(
                        &app,
                        "error",
                        Some(&endpoint),
                        Some("WiFi 连接已中断，请重新连接设备"),
                    );
                    return;
                }
            }
        }
    })
}

async fn write_encoded_frame(
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    mut frame: DeviceFrame,
) -> Result<(), String> {
    let raw = Zeroizing::new(frame.encode());
    let envelope = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
    let mut writer = writer.lock().await;
    let result = writer
        .write_all(envelope.as_slice())
        .await
        .map_err(|raw_error| {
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
    seq: u8,
    expected: &[FrameType],
) -> Result<CprFrame, String> {
    timeout(Duration::from_millis(RESPONSE_TIMEOUT_MS), async {
        loop {
            match responses.recv().await {
                Ok(frame) if frame.profile_id() == CPR_PROFILE_ID && frame.seq() == seq => {
                    let frame = CprFrame::try_from(&frame)
                        .map_err(|_| "设备返回了无法识别的 WiFi 响应".to_string())?;
                    if expected.contains(&frame.frame_type()) {
                        return Ok(frame);
                    }
                    if frame.frame_type() == FrameType::Error {
                        return Err("设备返回 WiFi 错误帧".to_string());
                    }
                }
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => {
                    return Err("WiFi 响应通道已关闭".to_string());
                }
            }
        }
    })
    .await
    .map_err(|_| "等待 WiFi 响应超时".to_string())?
}

async fn emit_decoded_frame(
    app: &AppHandle,
    endpoint: &str,
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    frame: &CprFrame,
    pulse_ox_trace: &mut PulseOxSampleTrace,
) {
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
                        "INFO",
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
                        "INFO",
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
        _ => {}
    }
}

#[derive(Default)]
struct PulseOxSampleTrace {
    last: Option<(Option<u8>, Option<u16>)>,
}

impl PulseOxSampleTrace {
    fn changed(&mut self, event: &TelemetryStreamSampleEvent) -> bool {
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
    }
}

fn historical_log(
    date_yyyymmdd: u32,
    record_index: u32,
    log: StoredLogPayload,
) -> HistoricalLogDto {
    HistoricalLogDto {
        date_yyyymmdd,
        record_index,
        timestamp_sec: log.timestamp_sec,
        level: log.level.as_str(),
        module: log.module_label().to_string(),
        event_name: log.event_label().to_string(),
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary: log.summary(),
    }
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
        },
    )
    .map_err(|error| format!("无法发送 WiFi 连接事件：{error}"))
}

#[cfg(test)]
mod tests {
    use super::{
        CprFrame, ErrorKind, FrameType, PulseOxSampleTrace, REQUEST_SEQ_MAX, REQUEST_SEQ_MIN,
        TelemetryStreamSampleEvent, broadcast, io, take_request_seq, wait_for_response,
        wifi_connect_error,
    };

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

            let response = wait_for_response(&mut receiver, REQUEST_SEQ_MIN, &[FrameType::Status])
                .await
                .unwrap();

            assert_eq!(response.seq(), REQUEST_SEQ_MIN);
        });
    }

    #[test]
    fn wifi_connect_error_explains_client_isolation_when_host_is_unreachable() {
        let error = io::Error::from(ErrorKind::HostUnreachable);

        assert_eq!(
            wifi_connect_error(&error),
            "电脑无法访问设备，请关闭路由器的访客网络或 AP/客户端隔离"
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
