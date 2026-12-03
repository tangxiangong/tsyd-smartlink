//! 管理单个 TCP 会话的握手、请求响应序号和读写任务。
//! 连接关闭与设备主动断开共用同一份会话状态。

use smartlink_storage::diagnostics;
use std::{
    io::{self, ErrorKind},
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::{TcpStream, tcp::OwnedWriteHalf},
    sync::{Mutex, Notify, broadcast},
    time::timeout,
};
use zeroize::Zeroizing;

use crate::desktop::history_export::ExportInbox;
use crate::desktop::host::{EventSink, async_runtime::JoinHandle};
use smartlink_protocol::{
    common::device::{DeviceFrame, DeviceFrameEvent},
    common::wifi::envelope::{WifiEnvelopeParser, encode_wifi_envelope},
    common::{CPR_PROFILE_ID, FrameType, HelloAckPayload, ProductFrame},
};

use super::{
    WifiConnectRequest, WifiConnectedDto,
    discovery::{probe_device_identity, require_wifi_profile},
    endpoint, pairing_pin_required,
    telemetry::{
        PulseOxSampleTrace, emit_connection_state, emit_decoded_frame, emit_remote_disconnect,
    },
    validate_pairing_pin,
};

pub(super) const TCP_CONNECT_TIMEOUT_MS: u64 = 3_000;
const TCP_DISCONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// 日志查询期间设备可能暂时不输出 TCP 数据；该周期只记录静默健康事件，不关闭 socket。
/// TCP EOF、读错误和写错误都会终止会话。
const DEVICE_READ_HEALTH_CHECK_INTERVAL: Duration = Duration::from_secs(12);
const RESPONSE_TIMEOUT_MS: u64 = 1_500;

pub(super) const REQUEST_SEQ_MIN: u8 = 0x01;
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

/// 单台设备当前的 TCP 会话及请求派发。
pub(in crate::desktop) struct DesktopWifiSession {
    inner: Arc<Mutex<DesktopWifiInner>>,
    responses: broadcast::Sender<DeviceFrame>,
    /// 串行需要独占设备侧读取状态的命令。
    pub(in crate::desktop) operation: Mutex<()>,
    history_request_id: AtomicU64,
    /// 独立于常规响应和遥测的批次接收队列。
    pub(in crate::desktop) export_inbox: ExportInbox,
}

// 对端未关闭读端时，写失败仍会结束会话。Notify 保存等待处理的唤醒，避免漏掉正在处理帧时发生的失败。
pub(super) struct WifiWriter {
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
            export_inbox: Default::default(),
        }
    }
}

impl DesktopWifiSession {
    pub(in crate::desktop) fn begin_history_request(&self, request_id: u64) {
        self.history_request_id
            .fetch_max(request_id, Ordering::AcqRel);
    }

    /// 返回 `request_id` 是否仍是当前 Wi-Fi 会话中的最新日志请求。
    pub(in crate::desktop) fn history_request_is_current(&self, request_id: u64) -> bool {
        self.history_request_id.load(Ordering::Acquire) == request_id
    }

    /// 与读取任务共用会话状态，EOF 清理后即可将会话从活动列表移除。
    pub(super) async fn is_connected(&self) -> bool {
        self.inner.lock().await.endpoint.is_some()
    }

    pub(super) async fn profile_id(&self) -> u16 {
        self.inner.lock().await.profile_id
    }

    pub(super) async fn connect(
        &self,
        app: EventSink,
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
        diagnostics::event(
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
            diagnostics::event(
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
            diagnostics::event(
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
        diagnostics::event(
            "INFO",
            "telemetry.tcp.connected",
            &format!(
                "endpoint={endpoint} elapsed_ms={}",
                started_at.elapsed().as_millis()
            ),
        );
        stream.set_nodelay(true).map_err(|error| {
            diagnostics::event(
                "ERROR",
                "telemetry.tcp.configure_failed",
                &format!("endpoint={endpoint} raw_error={error:?}"),
            );
            format!("无法配置 WiFi TCP：{error}")
        })?;

        // 模组可能在 MCU 登记 SocketSeed 前接受 TCP。保留连接并原地重试 Hello。
        let connected = probe_device_identity(&mut stream, &endpoint, &[profile_id])
            .await
            .map_err(|raw_error| {
                diagnostics::event(
                    "ERROR",
                    "telemetry.hello.response_failed",
                    &format!(
                        "endpoint={endpoint} profile_id={:?} raw_error={raw_error:?}",
                        request.profile_id
                    ),
                );
                raw_error
            })?;
        let app = app.for_connection(&connected.connection_id);
        let profile_id = connected.profile_id;
        diagnostics::event(
            "INFO",
            "telemetry.hello.succeeded",
            &format!(
                "endpoint={endpoint} profile_id={profile_id} total_elapsed_ms={}",
                started_at.elapsed().as_millis()
            ),
        );

        let (reader, writer) = stream.into_split();
        let writer = Arc::new(WifiWriter::new(writer));
        // 登记会话和读取任务的清理共用同一把锁，防止立即到达的 EOF 抢在登记前。
        let mut inner = self.inner.lock().await;
        self.export_inbox.connected();
        let reader_task = spawn_reader(
            app.clone(),
            endpoint.clone(),
            profile_id,
            reader,
            writer.clone(),
            self.responses.clone(),
            self.export_inbox.clone(),
            self.inner.clone(),
        );

        inner.writer = Some(writer);
        inner.reader_task = Some(reader_task);
        inner.endpoint = Some(endpoint.clone());
        inner.seq = REQUEST_SEQ_MIN + 1;
        inner.profile_id = profile_id;
        drop(inner);

        self.authenticate(pairing_pin).await.map_err(|error| {
            diagnostics::event(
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

    pub(super) async fn adopt_connected_stream(
        &self,
        app: EventSink,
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
        // 登记会话和读取任务的清理共用同一把锁，防止立即到达的 EOF 抢在登记前。
        let mut inner = self.inner.lock().await;
        let reader_task = spawn_reader(
            app.clone(),
            endpoint.clone(),
            profile_id,
            reader,
            writer.clone(),
            self.responses.clone(),
            self.export_inbox.clone(),
            self.inner.clone(),
        );
        inner.writer = Some(writer);
        inner.reader_task = Some(reader_task);
        inner.endpoint = Some(endpoint.clone());
        inner.seq = next_seq;
        inner.profile_id = profile_id;
        emit_connection_state(&app, "connected", Some(&endpoint), None)
    }

    pub(super) async fn disconnect(&self, app: EventSink) -> Result<(), String> {
        if let Some(endpoint) = self.disconnect_inner().await {
            emit_connection_state(&app, "disconnected", Some(&endpoint), None)?;
        }
        Ok(())
    }

    pub(super) async fn disconnect_inner(&self) -> Option<String> {
        self.export_inbox.disconnected();
        let (writer, task, endpoint) = {
            let mut inner = self.inner.lock().await;
            (
                inner.writer.take(),
                inner.reader_task.take(),
                inner.endpoint.take().unwrap_or_default(),
            )
        };

        if !endpoint.is_empty() {
            diagnostics::event(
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
                Ok(Ok(())) => diagnostics::event(
                    "INFO",
                    "telemetry.tcp.disconnect.write_shutdown",
                    &format!("endpoint={endpoint}"),
                ),
                Ok(Err(raw_error)) => diagnostics::event(
                    "WARN",
                    "telemetry.tcp.disconnect.write_shutdown_failed",
                    &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                ),
                Err(_) => diagnostics::event(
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
            diagnostics::event(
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

    pub(super) async fn write_command(&self, frame_type: FrameType) -> Result<(), String> {
        let mut responses = self.responses.subscribe();
        let frame = self.write_frame(frame_type, &[]).await?;
        wait_for_response(
            &mut responses,
            frame.profile_id(),
            frame.seq(),
            &[FrameType::Ack],
        )
        .await?;
        Ok(())
    }

    async fn write_frame(
        &self,
        frame_type: FrameType,
        payload: &[u8],
    ) -> Result<ProductFrame, String> {
        let (writer, mut frame) = self.prepare_frame(frame_type, payload).await?;
        if let Err(error) = write_encoded_frame(&writer, frame.to_device_frame()).await {
            frame.zeroize_payload();
            return Err(error);
        }
        Ok(frame)
    }

    /// 为 `frame_type` 和 `payload` 在当前连接预留一个请求序号，返回该连接的写端和完整帧。
    /// 未连接或无法编码时返回错误。重发该帧会沿用同一个 TCP 流和序号。
    async fn prepare_frame(
        &self,
        frame_type: FrameType,
        payload: &[u8],
    ) -> Result<(Arc<WifiWriter>, ProductFrame), String> {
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

        let frame = ProductFrame::new_for_profile(profile_id, frame_type, seq, payload)
            .map_err(|_| "无法创建 WiFi 请求".to_string())?;
        Ok((writer, frame))
    }

    pub(super) async fn request(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
    ) -> Result<ProductFrame, String> {
        self.request_with_timeout(frame_type, payload, expected, RESPONSE_TIMEOUT_MS)
            .await
    }

    pub(super) async fn request_with_timeout(
        &self,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        timeout_ms: u64,
    ) -> Result<ProductFrame, String> {
        let mut responses = self.responses.subscribe();
        let mut frame = self.write_frame(frame_type, payload).await?;
        let seq = frame.seq();
        let profile_id = frame.profile_id();
        frame.zeroize_payload();
        let result =
            wait_for_response_with_timeout(&mut responses, profile_id, seq, expected, timeout_ms)
                .await;
        if let Err(error) = &result {
            diagnostics::event(
                "ERROR",
                "telemetry.wifi.protocol.response_error",
                &format!(
                    "request_type={frame_type:?} profile_id=0x{profile_id:04X} seq={seq} timeout_ms={timeout_ms} raw_error={error:?}"
                ),
            );
        }
        result
    }

    /// 发送导出的 `opcode` 与 `payload`，等待 `expected` 或设备错误。
    /// `retry_open_token` 指定可以原帧重发的导出 OPEN。写入失败、取消或超时返回错误。
    pub(in crate::desktop) async fn request_export_control(
        &self,
        opcode: FrameType,
        payload: &[u8],
        expected: FrameType,
        retry_open_token: Option<u32>,
    ) -> Result<ProductFrame, String> {
        let expected = [expected, FrameType::Error];
        if let Some(token) = retry_open_token {
            let (writer, frame) = self.prepare_frame(opcode, payload).await?;
            let mut responses = self.responses.subscribe();
            return self
                .export_inbox
                .request_open(
                    token,
                    frame.seq(),
                    Duration::from_millis(super::history::LOG_QUERY_TIMEOUT_MS),
                    || write_encoded_frame(&writer, frame.to_device_frame()),
                    match_response(&mut responses, frame.profile_id(), frame.seq(), &expected),
                )
                .await;
        }
        self.request_with_timeout(
            opcode,
            payload,
            &expected,
            super::history::LOG_QUERY_TIMEOUT_MS,
        )
        .await
    }

    /// 发送导出 `opcode` 与 `payload`，返回设备类型和请求序号。
    /// 写入失败或帧格式不合法时返回错误。
    pub(in crate::desktop) async fn write_export_frame(
        &self,
        opcode: FrameType,
        payload: &[u8],
    ) -> Result<(u16, u8), String> {
        let frame = self.write_frame(opcode, payload).await?;
        Ok((frame.profile_id(), frame.seq()))
    }
}

async fn shutdown_write_half<W>(writer: &mut W) -> io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    writer.shutdown().await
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

fn wifi_connect_error(error: &io::Error) -> String {
    match error.kind() {
        ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => {
            "电脑无法连接设备上报的 Wi-Fi 地址，请确认设备当前的 IP 地址和联网状态".to_string()
        }
        ErrorKind::ConnectionRefused => "设备 WiFi 服务尚未就绪，请稍后重试".to_string(),
        _ => "无法连接 WiFi 设备，请确认电脑和设备位于同一局域网".to_string(),
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_reader(
    app: EventSink,
    endpoint: String,
    profile_id: u16,
    mut reader: tokio::net::tcp::OwnedReadHalf,
    writer: Arc<WifiWriter>,
    responses: broadcast::Sender<DeviceFrame>,
    export_inbox: ExportInbox,
    inner: Arc<Mutex<DesktopWifiInner>>,
) -> JoinHandle<()> {
    let context = diagnostics::current_context();
    crate::desktop::host::async_runtime::spawn(diagnostics::with_context(context, async move {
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
                    diagnostics::event(
                        "WARN",
                        "telemetry.tcp.eof",
                        &format!("endpoint={endpoint} reason=peer_closed"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    export_inbox.disconnected();
                    let _ = emit_connection_state(&app, "disconnected", Some(&endpoint), None);
                    return;
                }
                Ok(Ok(read_len)) => {
                    silent_intervals = 0;
                    for decoded in parser.push_bytes(&buf[..read_len]) {
                        match decoded {
                            Ok(frame) if frame.profile_id() != profile_id => continue,
                            Ok(frame) if export_inbox.dispatch(&frame) => continue,
                            Ok(frame) => {
                                let _ = app.emit(
                                    "device-frame",
                                    DeviceFrameEvent::new(format!("wifi:{endpoint}"), &frame),
                                );
                                let _ = responses.send(frame.clone());
                                match ProductFrame::try_from(&frame) {
                                    Ok(product_frame) => {
                                        emit_decoded_frame(
                                            &app,
                                            &endpoint,
                                            &writer,
                                            &product_frame,
                                            &mut pulse_ox_trace,
                                        )
                                        .await;
                                    }
                                    Err(smartlink_protocol::common::ProtocolError::BadProfile) => {}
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
                    diagnostics::event(
                        "ERROR",
                        "telemetry.tcp.reader_failed",
                        &format!("endpoint={endpoint} raw_error={raw_error:?}"),
                    );
                    clear_wifi_connection(&inner, &endpoint).await;
                    export_inbox.disconnected();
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
                        diagnostics::event(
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

pub(super) async fn write_encoded_frame(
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
            diagnostics::event(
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
) -> Result<ProductFrame, String> {
    wait_for_response_with_timeout(responses, profile_id, seq, expected, RESPONSE_TIMEOUT_MS).await
}

async fn wait_for_response_with_timeout(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
    timeout_ms: u64,
) -> Result<ProductFrame, String> {
    timeout(
        Duration::from_millis(timeout_ms),
        match_response(responses, profile_id, seq, expected),
    )
    .await
    .map_err(|_| "等待 WiFi 响应超时".to_string())?
}

/// 从 `responses` 匹配设备 `profile_id`、请求 `seq` 及 `expected` 中的响应类型。
/// 返回匹配的帧，解码或设备拒绝、通道关闭时返回错误。等待时限由调用方控制。
async fn match_response(
    responses: &mut broadcast::Receiver<DeviceFrame>,
    profile_id: u16,
    seq: u8,
    expected: &[FrameType],
) -> Result<ProductFrame, String> {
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
                    diagnostics::event(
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
                let frame = ProductFrame::try_from(&device_frame).map_err(|error| {
                        diagnostics::event(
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
                    diagnostics::event(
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
                diagnostics::record(
                    "WARN",
                    "telemetry.wifi.responses.lagged",
                    serde_json::json!({"dropped": count, "seq": seq, "profile_id": profile_id}),
                );
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                return Err("WiFi 响应通道已关闭".to_string());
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

fn device_error_message(transport: &str, frame: &ProductFrame) -> String {
    frame.payload().first().map_or_else(
        || format!("设备返回{transport}错误帧"),
        |opcode| format!("设备返回{transport}错误帧：request_opcode=0x{opcode:02X}"),
    )
}

async fn clear_wifi_connection(inner: &Arc<Mutex<DesktopWifiInner>>, endpoint: &str) {
    let mut inner = inner.lock().await;
    if inner.endpoint.as_deref() == Some(endpoint) {
        inner.writer = None;
        inner.endpoint = None;
        inner.reader_task = None;
    }
}

pub(super) fn connected_dto_from_hello_ack(
    endpoint: &str,
    frame: &ProductFrame,
) -> Result<WifiConnectedDto, String> {
    if frame.frame_type() != FrameType::HelloAck {
        return Err("WiFi 握手收到无法识别的设备响应".to_string());
    }

    let info = HelloAckPayload::decode(frame.profile_id(), frame.payload())
        .map_err(|_| "WiFi 握手设备信息无效".to_string())?;

    Ok(WifiConnectedDto {
        connection_id: uuid::Uuid::new_v4().to_string(),
        endpoint: endpoint.to_string(),
        protocol_version: smartlink_protocol::common::device::protocol_version_string(),
        profile_id: info.profile_id,
        firmware: info.firmware(),
        product_number: info.product_number(),
        model: info.model,
    })
}

#[cfg(test)]
mod tests {
    //! 用回环 TCP 和内存流验证会话交互、超时及请求序号。

    use tokio::{io::duplex, net::TcpListener};

    use smartlink_protocol::common::INFUSION_PROFILE_ID;

    use super::{super::history::LOG_QUERY_TIMEOUT_MS, *};

    #[test]
    fn failed_write_wakes_reader_without_peer_eof() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let client = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (_peer, _) = listener.accept().await.unwrap();
            let (_reader, stream) = client.into_split();
            let writer = std::sync::Arc::new(super::WifiWriter::new(stream));
            writer.stream.lock().await.shutdown().await.unwrap();
            let frame = ProductFrame::new_for_profile(CPR_PROFILE_ID, FrameType::GetStatus, 1, &[])
                .unwrap();
            assert!(
                super::write_encoded_frame(&writer, frame.to_device_frame())
                    .await
                    .is_err()
            );
            // 模拟没有数据也没有 EOF 的读端。读取前发生的写失败也应唤醒读端。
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
    fn shutdown_write_half_sends_eof_before_dropping_the_stream() {
        crate::desktop::host::async_runtime::block_on(async {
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
    fn response_wait_ignores_high_half_async_frame_before_direct_response() {
        crate::desktop::host::async_runtime::block_on(async {
            let (responses, _) = broadcast::channel(4);
            let mut receiver = responses.subscribe();
            let async_status =
                ProductFrame::new_for_profile(CPR_PROFILE_ID, FrameType::Status, 0x80, &[0x80])
                    .unwrap()
                    .to_device_frame();
            let direct_status = ProductFrame::new_for_profile(
                CPR_PROFILE_ID,
                FrameType::Status,
                REQUEST_SEQ_MIN,
                &[0x01],
            )
            .unwrap()
            .to_device_frame();
            responses.send(async_status).unwrap();
            responses.send(direct_status).unwrap();

            let response = wait_for_response(
                &mut receiver,
                smartlink_protocol::common::CPR_PROFILE_ID,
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
            crate::desktop::host::async_runtime::block_on(async {
                let (responses, _) = broadcast::channel(2);
                let mut receiver = responses.subscribe();
                responses
                    .send(
                        ProductFrame::new_for_profile(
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
}
