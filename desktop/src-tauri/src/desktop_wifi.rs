use std::{net::SocketAddr, sync::Arc, time::Duration};

use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, tcp::OwnedWriteHalf},
    sync::{Mutex, broadcast},
    time::timeout,
};

use crate::{
    ble_protocol::{
        BleFrame, CprMode, DeviceRunState, FrameType, LogEventPayload, LogLevel, StatusPayload,
        StreamSamplePayload, TargetsPayload,
    },
    wifi_envelope::{WifiEnvelopeParser, encode_wifi_envelope},
};

const HELLO_ACK_PAYLOAD_LEN: usize = 5;
const TCP_CONNECT_TIMEOUT_MS: u64 = 3_000;
const RESPONSE_TIMEOUT_MS: u64 = 1_500;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectRequest {
    host: String,
    port: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiConnectedDto {
    endpoint: String,
    protocol_version: u8,
    model_id: u8,
    firmware: String,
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
struct TelemetryStatusEvent {
    state: &'static str,
    mode: &'static str,
    runtime_seconds: u32,
    battery_percent: Option<u8>,
    fault_code: u16,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryStreamSampleEvent {
    depth_mm: Option<f32>,
    rate_bpm: Option<f32>,
    tidal_volume_ml: Option<u16>,
    etco2_mmhg: Option<f32>,
    flags: u16,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryTargetsEvent {
    target_depth_mm: Option<f32>,
    target_rate_bpm: Option<f32>,
    target_tidal_volume_ml: Option<u16>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TelemetryLogEvent {
    level: &'static str,
    module: String,
    code: u16,
    arg0: u16,
    arg1: u16,
    summary: String,
}

pub struct DesktopWifiState {
    inner: Arc<Mutex<DesktopWifiInner>>,
    responses: broadcast::Sender<BleFrame>,
}

struct DesktopWifiInner {
    writer: Option<Arc<Mutex<OwnedWriteHalf>>>,
    reader_task: Option<JoinHandle<()>>,
    endpoint: Option<String>,
    seq: u8,
}

impl Default for DesktopWifiState {
    fn default() -> Self {
        let (responses, _) = broadcast::channel(32);
        Self {
            inner: Arc::new(Mutex::new(DesktopWifiInner {
                writer: None,
                reader_task: None,
                endpoint: None,
                seq: 1,
            })),
            responses,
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
        .map_err(|_| "WiFi 连接超时".to_string())?
        .map_err(|error| format!("无法连接 WiFi 设备：{error}"))?;
        stream
            .set_nodelay(true)
            .map_err(|error| format!("无法配置 WiFi TCP：{error}"))?;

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
            inner.seq = 1;
        }

        let mut responses = self.responses.subscribe();
        let hello = self.write_command(FrameType::Hello).await?;
        let frame = wait_for_response(&mut responses, hello.seq(), &[FrameType::HelloAck]).await?;
        let connected = connected_dto_from_hello_ack(&endpoint, &frame)?;
        emit_connection_state(&app, "connected", Some(&endpoint), None)?;
        Ok(connected)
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

    async fn write_command(&self, frame_type: FrameType) -> Result<BleFrame, String> {
        self.write_frame(frame_type, &[]).await
    }

    async fn write_frame(&self, frame_type: FrameType, payload: &[u8]) -> Result<BleFrame, String> {
        let (writer, seq) = {
            let mut inner = self.inner.lock().await;
            let writer = inner
                .writer
                .as_ref()
                .cloned()
                .ok_or_else(|| "WiFi 未连接".to_string())?;
            let seq = inner.seq;
            inner.seq = inner.seq.wrapping_add(1);
            if inner.seq == 0 {
                inner.seq = 1;
            }
            (writer, seq)
        };

        let frame = BleFrame::new(frame_type, seq, payload)
            .map_err(|error| format!("无法构造 WiFi 帧：{error:?}"))?;
        write_encoded_frame(&writer, &frame).await?;
        Ok(frame)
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
) -> Result<(), String> {
    state.disconnect(app).await
}

#[tauri::command]
pub async fn wifi_start_stream(state: State<'_, DesktopWifiState>) -> Result<(), String> {
    let frame = state.write_command(FrameType::StartStream).await?;
    let mut responses = state.responses.subscribe();
    let _ = wait_for_response(&mut responses, frame.seq(), &[FrameType::Ack]).await?;
    Ok(())
}

#[tauri::command]
pub async fn wifi_stop_stream(state: State<'_, DesktopWifiState>) -> Result<(), String> {
    let frame = state.write_command(FrameType::StopStream).await?;
    let mut responses = state.responses.subscribe();
    let _ = wait_for_response(&mut responses, frame.seq(), &[FrameType::Ack]).await?;
    Ok(())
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

fn spawn_reader(
    app: AppHandle,
    endpoint: String,
    mut reader: tokio::net::tcp::OwnedReadHalf,
    writer: Arc<Mutex<OwnedWriteHalf>>,
    responses: broadcast::Sender<BleFrame>,
    inner: Arc<Mutex<DesktopWifiInner>>,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut parser = WifiEnvelopeParser::new();
        let mut buf = [0u8; 256];

        loop {
            match reader.read(&mut buf).await {
                Ok(0) => {
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_connection_state(&app, "disconnected", Some(&endpoint), None);
                    return;
                }
                Ok(read_len) => match parser.push_bytes(&buf[..read_len]) {
                    Ok(frames) => {
                        for frame in frames {
                            let _ = responses.send(frame.clone());
                            emit_decoded_frame(&app, &writer, &frame).await;
                        }
                    }
                    Err(error) => {
                        let _ = emit_connection_state(
                            &app,
                            "error",
                            Some(&endpoint),
                            Some(&format!("无法解析 WiFi 数据：{error:?}")),
                        );
                    }
                },
                Err(error) => {
                    clear_wifi_connection(&inner, &endpoint).await;
                    let _ = emit_connection_state(
                        &app,
                        "error",
                        Some(&endpoint),
                        Some(&format!("WiFi 连接已中断：{error}")),
                    );
                    return;
                }
            }
        }
    })
}

async fn write_encoded_frame(
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    frame: &BleFrame,
) -> Result<(), String> {
    let envelope = encode_wifi_envelope(&frame.encode());
    let mut writer = writer.lock().await;
    writer
        .write_all(&envelope)
        .await
        .map_err(|error| format!("无法发送 WiFi 帧：{error}"))
}

async fn wait_for_response(
    responses: &mut broadcast::Receiver<BleFrame>,
    seq: u8,
    expected: &[FrameType],
) -> Result<BleFrame, String> {
    timeout(Duration::from_millis(RESPONSE_TIMEOUT_MS), async {
        loop {
            match responses.recv().await {
                Ok(frame) if frame.seq() == seq && expected.contains(&frame.frame_type()) => {
                    return Ok(frame);
                }
                Ok(frame) if frame.seq() == seq && frame.frame_type() == FrameType::Error => {
                    return Err("设备返回 WiFi 错误帧".to_string());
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
    writer: &Arc<Mutex<OwnedWriteHalf>>,
    frame: &BleFrame,
) {
    match frame.frame_type() {
        FrameType::Status => match StatusPayload::decode(frame.payload()) {
            Ok(status) => {
                let _ = app.emit("ble-status", status_event(status));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码 WiFi 状态帧：{error:?}")),
                );
            }
        },
        FrameType::StreamSample => match StreamSamplePayload::decode(frame.payload()) {
            Ok(sample) => {
                let _ = app.emit("ble-stream-sample", stream_sample_event(sample));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码 WiFi 实时数据帧：{error:?}")),
                );
            }
        },
        FrameType::Targets => match TargetsPayload::decode(frame.payload()) {
            Ok(targets) => {
                let _ = app.emit("ble-targets", targets_event(targets));
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码 WiFi 目标帧：{error:?}")),
                );
            }
        },
        FrameType::LogEvent => match LogEventPayload::decode(frame.payload()) {
            Ok(log) => {
                let _ = app.emit("ble-log-event", log_event(log));
                if let Ok(ack) = BleFrame::new(FrameType::LogAck, frame.seq(), &[]) {
                    let _ = write_encoded_frame(writer, &ack).await;
                }
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "error",
                    None,
                    Some(&format!("无法解码 WiFi 日志帧：{error:?}")),
                );
            }
        },
        _ => {}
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
    frame: &BleFrame,
) -> Result<WifiConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err(format!("WiFi 握手收到意外响应：{:?}", frame.frame_type()));
    }

    let payload = frame.payload();
    if payload.len() != HELLO_ACK_PAYLOAD_LEN {
        return Err("WiFi 握手响应长度无效".to_string());
    }

    Ok(WifiConnectedDto {
        endpoint: endpoint.to_string(),
        protocol_version: payload[0],
        model_id: payload[1],
        firmware: format!("{}.{}.{}", payload[2], payload[3], payload[4]),
    })
}

fn status_event(status: StatusPayload) -> TelemetryStatusEvent {
    TelemetryStatusEvent {
        state: run_state_name(status.state),
        mode: cpr_mode_name(status.mode),
        runtime_seconds: status.runtime_seconds,
        battery_percent: status.battery_percent,
        fault_code: status.fault_code,
    }
}

fn stream_sample_event(sample: StreamSamplePayload) -> TelemetryStreamSampleEvent {
    TelemetryStreamSampleEvent {
        depth_mm: sample.depth_mm,
        rate_bpm: sample.rate_bpm,
        tidal_volume_ml: sample.tidal_volume_ml,
        etco2_mmhg: sample.etco2_mmhg,
        flags: sample.flags,
    }
}

fn targets_event(targets: TargetsPayload) -> TelemetryTargetsEvent {
    TelemetryTargetsEvent {
        target_depth_mm: targets.target_depth_mm,
        target_rate_bpm: targets.target_rate_bpm,
        target_tidal_volume_ml: targets.target_tidal_volume_ml,
    }
}

fn log_event(log: LogEventPayload) -> TelemetryLogEvent {
    TelemetryLogEvent {
        level: log_level_name(log.level),
        module: log_module_name(log.module).to_string(),
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary: format!(
            "{} 事件 0x{:04X} 参数 {}, {}",
            log_module_name(log.module),
            log.code,
            log.arg0,
            log.arg1
        ),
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
        LogLevel::Warn => "WARN",
        LogLevel::Error => "ERROR",
    }
}

fn log_module_name(module: u8) -> &'static str {
    match module {
        1 => "press",
        2 => "ventilation",
        3 => "battery",
        4 => "co2",
        5 => "ble",
        6 => "system",
        _ => "unknown",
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
