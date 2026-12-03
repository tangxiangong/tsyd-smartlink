//! 通过认证后的蓝牙或 Wi-Fi 会话批量查询和导出设备历史日志。

use std::{future::Future, pin::pin, sync::Arc, time::Duration};

use futures::future::{Either, select};
use serde::Deserialize;
use serde_json::json;
use smartlink_protocol::common::{
    FrameType, LogDayPayload, ProductFrame, StoredLogPayload,
    device::DeviceFrame,
    history::{has_date_buckets, matches, past_start},
    history_export::{
        BatchDecoder, BatchError, BatchProgress, BatchRequest, CREDIT_WINDOW, MAX_BATCH_RECORDS,
    },
};
use smartlink_storage::diagnostics;
use tokio::{
    sync::{Mutex, broadcast, watch},
    time::{Instant, timeout_at},
};

use super::{
    ble::{DesktopBleSession, DesktopBleState},
    host::EventSink,
    wifi::{
        DesktopWifiSession, DesktopWifiState, HistoricalLogDto, HistoryCursorDto,
        HistoryFiltersDto, HistoryPageDto, historical_log, history_matches,
        validate_history_filters,
    },
};

/// 等待设备产生下一片有效数据的最大静默时间。
const BATCH_IDLE_TIMEOUT: Duration = Duration::from_secs(8);
/// 文件导出的同一记录范围最多重读三次，首次读取另计。
const EXPORT_BATCH_RETRIES: usize = 3;
/// 文件导出 OPEN 未收到应答时最多重发两次，首次发送另计。
const EXPORT_OPEN_RETRIES: usize = 2;
/// 快照失效时由原生导出控制器识别的错误内容。
const SNAPSHOT_EXPIRED: &str = "日志导出快照已失效，请重新导出";
/// 用户暂停或取消时中止等待的错误内容。
const BATCH_CANCELED: &str = "日志导出读取已取消";

/// 无线接收器识别的停止条件。
#[derive(Clone, Copy)]
enum Stop {
    /// 停止指定快照的读取，允许以后继续使用该快照。
    Snapshot(u32),
    /// 链路已经或正在断开，停止此连接的全部读取。
    Disconnected,
}

impl Stop {
    /// 如果当前原因会终止 `token` 的读取，返回诊断信息。
    fn error_for(self, token: u32) -> Option<&'static str> {
        match self {
            Self::Snapshot(stopped) if stopped == token => Some(BATCH_CANCELED),
            Self::Disconnected => Some("导出日志时设备连接已断开"),
            _ => None,
        }
    }
}

/// 等待 `stop` 关闭连接或停止 `token`，返回对应的中止原因。
async fn wait_for_stop(stop: &mut watch::Receiver<Option<Stop>>, token: u32) -> &'static str {
    stop.wait_for(|value| value.and_then(|reason| reason.error_for(token)).is_some())
        .await
        .ok()
        .and_then(|value| value.and_then(|reason| reason.error_for(token)))
        .unwrap_or(BATCH_CANCELED)
}

/// 快照的调用方决定自动重试次数。
#[derive(Clone, Copy, PartialEq, Eq)]
enum HistoryUse {
    /// 写入可续传的导出文件。
    Export,
    /// 读取交互式历史列表的一页。
    List,
}

/// 保留在当前连接上的一项冻结目录，允许连续批次共用。
#[derive(Clone, Copy)]
struct SnapshotDay {
    /// 创建这项目录的日志快照标识。
    token: u32,
    /// 该快照中对应的倒序目录索引。
    index: u16,
    /// 返回目录的设备类型。
    profile: u16,
    /// 固定日期、记录数及目录总量。
    details: LogDayPayload,
}

/// 批次读取失败的原因及重传依据。
enum ReadFailure {
    /// 会话或导出请求已经停止。
    Stopped(&'static str),
    /// 链路写入失败、接收丢包或无进展超时。
    Transport(String),
    /// 数据校验失败或设备拒绝当前批次。
    Protocol(BatchError),
}

impl ReadFailure {
    /// 返回能通过重新绑定快照、重读同一范围恢复的失败。
    fn retryable(&self) -> bool {
        matches!(
            self,
            Self::Transport(_) | Self::Protocol(BatchError::Malformed | BatchError::Unavailable)
        )
    }

    /// 返回传给导出控制器的错误文本。
    fn message(self) -> String {
        match self {
            Self::Stopped(reason) => reason.to_string(),
            Self::Transport(reason) => reason,
            Self::Protocol(error) => batch_error(error),
        }
    }
}

/// 无线快照控制命令的设备或链路错误。
enum ControlFailure {
    /// 写入失败或没有收到响应。
    Transport(String),
    /// 设备报告了明确的批量错误，或 OPENED 载荷无法校验。
    Protocol(BatchError),
    /// 设备返回了其他无法分类的错误。
    Rejected,
}

impl ControlFailure {
    /// 返回设备是否明确拒绝该控制请求；未收到应答或应答畸形时仍可能存在绑定。
    fn rejected_by_device(&self) -> bool {
        matches!(
            self,
            Self::Rejected
                | Self::Protocol(BatchError::Unavailable | BatchError::Range | BatchError::Expired)
        )
    }

    /// 返回传给调用方的控制命令错误文本。
    fn message(self) -> String {
        match self {
            Self::Transport(reason) => reason,
            Self::Protocol(error) => batch_error(error),
            Self::Rejected => "设备拒绝日志导出请求".to_string(),
        }
    }
}

/// 仅在连接的操作锁内修改的批量协议状态。
#[derive(Default)]
struct SnapshotState {
    /// 最近一次读取的快照目录。同一天内连续请求复用它。
    day: Option<SnapshotDay>,
    /// 正在打开或读取日志文件的导出快照标识。
    export_token: Option<u32>,
    /// 列表读取结束时或文件导出退出时需要设备确认释放的快照。
    pending_close: Option<u32>,
}

/// 每条连接专用的批量响应收件箱和取消标记。
#[derive(Clone)]
pub(super) struct ExportInbox {
    /// 仅接收批量数据与结束帧，不占用常规命令响应容量。
    frames: broadcast::Sender<DeviceFrame>,
    /// 当前链路或某个快照的停止条件。
    stop: watch::Sender<Option<Stop>>,
    /// 当前连接持有的快照及目录状态。
    snapshot: Arc<Mutex<SnapshotState>>,
}

impl Default for ExportInbox {
    /// 返回空队列，容量可容纳完整发送窗口和结束帧。
    fn default() -> Self {
        Self {
            frames: broadcast::channel(usize::from(CREDIT_WINDOW) + 1).0,
            stop: watch::channel(None).0,
            snapshot: Arc::default(),
        }
    }
}

impl ExportInbox {
    /// 通过 `write` 在原连接发送同一 OPEN，等待已经订阅的 `response`。
    /// `token` 用于识别停止请求，`seq` 关联诊断，`response_timeout` 是每次写完后的应答时限。
    /// 返回设备应答；写入失败、用户停止、断连或耗尽重试时返回错误。
    pub(super) async fn request_open<W>(
        &self,
        token: u32,
        seq: u8,
        response_timeout: Duration,
        write: impl Fn() -> W + Send,
        response: impl Future<Output = Result<ProductFrame, String>> + Send,
    ) -> Result<ProductFrame, String>
    where
        W: Future<Output = Result<(), String>> + Send,
    {
        let mut stop = self.stop.subscribe();
        let mut response = pin!(response);
        let mut retries = 0;
        loop {
            if let Some(reason) = (*stop.borrow()).and_then(|reason| reason.error_for(token)) {
                return Err(reason.to_string());
            }
            // 写完整帧，再响应取消。所有尝试共用同一订阅，迟到的 OPENED 仍可完成请求。
            write().await?;
            let canceled = pin!(wait_for_stop(&mut stop, token));
            let waiting = select(canceled, response.as_mut());
            match tokio::time::timeout(response_timeout, waiting).await {
                Ok(Either::Left((reason, _))) => return Err(reason.to_string()),
                Ok(Either::Right((result, _))) => return result,
                Err(_) if retries < EXPORT_OPEN_RETRIES => {
                    retries += 1;
                    diagnostics::record(
                        "WARN",
                        "history_export.open_retry",
                        json!({
                            "seq": seq, "retry": retries, "max_retries": EXPORT_OPEN_RETRIES,
                        }),
                    );
                }
                Err(_) => {
                    return Err(format!(
                        "等待日志导出快照响应超时：HistoryExportOpen seq={seq}"
                    ));
                }
            }
        }
    }

    /// 为新连接启动批量接收，清除断开旧链路时留下的停止标记。
    pub(super) fn connected(&self) {
        self.stop.send_replace(None);
    }

    /// 唤醒该连接上正在等待数据的批次，使断链不必等待完整批次或网络超时。
    pub(super) fn disconnected(&self) {
        self.stop.send_replace(Some(Stop::Disconnected));
    }

    /// 若 `frame` 属于批量数据或结束帧，转入独立队列并返回 `true`。
    pub(super) fn dispatch(&self, frame: &DeviceFrame) -> bool {
        if matches!(
            FrameType::try_from(frame.opcode()),
            Ok(FrameType::HistoryExportData | FrameType::HistoryExportEnd)
        ) {
            let _ = self.frames.send(frame.clone());
            return true;
        }
        false
    }
}

/// 此次导出使用的已认证无线链路。
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Transport {
    /// 蓝牙外设会话。
    Bluetooth,
    /// 已建立的 Wi-Fi TCP 会话。
    Wifi,
}

/// 定位无线会话及它在设备上的导出快照。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    /// 本次连接使用的无线链路类型。
    transport: Transport,
    /// 当前蓝牙外设 ID 或 Wi-Fi 端点。
    address: String,
    /// 设备端快照的非零标识。
    token: u32,
}

/// 打开或恢复一份无线日志快照的参数。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenRequest {
    /// 当前设备地址和快照标识。
    #[serde(flatten)]
    target: Target,
    /// 为真时要求设备识别旧快照及边界。
    resume: bool,
    /// 新的日志操作代次，可取消仍在进行的列表读取。
    request_id: u64,
}

/// 从无线快照读取一个导出批次的参数。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadRequest {
    /// 当前设备地址和快照标识。
    #[serde(flatten)]
    target: Target,
    /// 上次已提交的快照游标，空时从最新记录开始。
    cursor: Option<HistoryCursorDto>,
    /// 界面选择的日志筛选条件。
    filters: HistoryFiltersDto,
    /// 此设备声明的每批最大记录数。
    limit: u8,
    /// 界面用来匹配当前批次进度的读取代次。
    request_id: u64,
}

/// 在当前无线链路上批量读取列表的一页或一次筛选扫描。
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListRequest {
    /// 当前蓝牙或 Wi-Fi 会话类型。
    transport: Transport,
    /// 当前外设 ID 或 TCP 端点。
    address: String,
    /// 最新的列表请求代次，用于使上一请求退出。
    request_id: u64,
    /// 上一页的日期目录游标，空时从最新记录开始。
    cursor: Option<HistoryCursorDto>,
    /// 列表选择的日志筛选条件。
    filters: HistoryFiltersDto,
    /// 这一页最多需要的匹配条数。
    page_size: u32,
    /// 这一页最多检查的原始条数。
    scan_size: u32,
    /// 日期筛选下，从该游标跳过的原始条数。
    skip_records: u32,
}

/// 保存在原生侧的蓝牙或 TCP 会话引用。
enum Link {
    /// 蓝牙外设的当前连接实例。
    Bluetooth(Arc<DesktopBleSession>),
    /// 当前 Wi-Fi TCP 会话。
    Wifi(Arc<DesktopWifiSession>),
}

impl Link {
    /// 在 `ble` 或 `wifi` 状态查找 `target` 对应的会话，未连接或 token 为零时返回错误。
    async fn resolve(
        ble: &DesktopBleState,
        wifi: &DesktopWifiState,
        target: &Target,
    ) -> Result<Self, String> {
        if target.token == 0 {
            return Err("日志导出快照标识无效".to_string());
        }
        Self::resolve_session(ble, wifi, &target.transport, &target.address).await
    }

    /// 返回 `ble` 或 `wifi` 中 `transport` 和 `address` 对应的连接，未连接时返回错误。
    async fn resolve_session(
        ble: &DesktopBleState,
        wifi: &DesktopWifiState,
        transport: &Transport,
        address: &str,
    ) -> Result<Self, String> {
        match transport {
            Transport::Bluetooth => ble.export_session(address).await.map(Self::Bluetooth),
            Transport::Wifi => wifi.export_session(address).await.map(Self::Wifi),
        }
    }

    /// 返回与日志列表及设备会话操作共享的连接互斥锁。
    fn operation(&self) -> &Mutex<()> {
        match self {
            Self::Bluetooth(session) => &session.lifecycle,
            Self::Wifi(session) => &session.operation,
        }
    }

    /// 根据 `request_id` 使该设备上较早的列表请求退出。
    fn begin_history_request(&self, request_id: u64) {
        match self {
            Self::Bluetooth(session) => session.begin_history_request(request_id),
            Self::Wifi(session) => session.begin_history_request(request_id),
        }
    }

    /// 当列表的 `request_id` 已被新的查询或导出替换时返回取消错误。
    fn ensure_list_current(&self, request_id: u64) -> Result<(), String> {
        let current = match self {
            Self::Bluetooth(session) => session.history_request_is_current(request_id),
            Self::Wifi(session) => session.history_request_is_current(request_id),
        };
        if !current {
            return Err("日志查询已被新的请求取消".to_string());
        }
        Ok(())
    }

    /// 返回当前连接的批量数据收件箱。
    fn inbox(&self) -> &ExportInbox {
        match self {
            Self::Bluetooth(session) => &session.export_inbox,
            Self::Wifi(session) => &session.export_inbox,
        }
    }

    /// 发送 `opcode` 和 `payload`，返回 `expected` 应答，失败时给出设备状态或链路错误。
    /// 仅文件导出的 OPEN 传入 `retry_open_token`，允许在该快照仍活动时重发。
    async fn command(
        &self,
        opcode: FrameType,
        payload: &[u8],
        expected: FrameType,
        retry_open_token: Option<u32>,
    ) -> Result<ProductFrame, ControlFailure> {
        let response = match self {
            Self::Bluetooth(session) => {
                session
                    .request_export_control(opcode, payload, expected, retry_open_token)
                    .await
            }
            Self::Wifi(session) => {
                session
                    .request_export_control(opcode, payload, expected, retry_open_token)
                    .await
            }
        }
        .map_err(ControlFailure::Transport)?;
        if response.frame_type() == FrameType::Error {
            if let [request, status] = response.payload()
                && *request == opcode as u8
            {
                BatchError::check_status(*status).map_err(ControlFailure::Protocol)?;
            }
            return Err(ControlFailure::Rejected);
        }
        Ok(response)
    }

    /// 写出由独立队列处理的 `opcode` 和 `payload`。
    /// 返回设备类型和请求序号，写入失败时返回错误。
    async fn send(&self, opcode: FrameType, payload: &[u8]) -> Result<(u16, u8), String> {
        match self {
            Self::Bluetooth(session) => session.write_export_frame(opcode, payload).await,
            Self::Wifi(session) => session.write_export_frame(opcode, payload).await,
        }
    }

    /// 为 `purpose` 打开 `token` 快照。`resume` 请求重新绑定现有快照。
    /// 成功返回设备允许的批次大小，参数或链路失效时返回错误。
    async fn open_snapshot(
        &self,
        token: u32,
        resume: bool,
        purpose: HistoryUse,
    ) -> Result<u8, ControlFailure> {
        let token_bytes = token.to_le_bytes();
        let mut payload = [0; 5];
        payload[..4].copy_from_slice(&token_bytes);
        payload[4] = u8::from(resume);
        let response = self
            .command(
                FrameType::HistoryExportOpen,
                &payload,
                FrameType::HistoryExportOpened,
                (purpose == HistoryUse::Export).then_some(token),
            )
            .await?;
        let bytes = response.payload();
        if bytes.len() != 5
            || bytes[..4] != token_bytes
            || !(1..=MAX_BATCH_RECORDS).contains(&bytes[4])
        {
            return Err(ControlFailure::Protocol(BatchError::Malformed));
        }
        Ok(bytes[4])
    }

    /// 关闭 `token` 的传输且保留设备快照，设备拒绝或连接异常时返回错误。
    async fn close_snapshot(&self, token: u32) -> Result<(), String> {
        self.command(
            FrameType::HistoryExportClose,
            &token.to_le_bytes(),
            FrameType::Ack,
            None,
        )
        .await
        .map_err(ControlFailure::message)?;
        Ok(())
    }

    /// 关闭仍待释放的文件或列表快照。未收到设备确认时保留标识，供下次操作重试。
    async fn close_pending_snapshot(&self) -> Result<(), String> {
        let snapshot = &self.inbox().snapshot;
        let token = snapshot.lock().await.pending_close;
        if let Some(token) = token {
            self.close_snapshot(token).await?;
            snapshot.lock().await.pending_close = None;
        }
        Ok(())
    }

    /// 返回 `token` 快照的 `index` 目录项和关联设备类型，目录读取失败时返回错误。
    async fn snapshot_day(&self, token: u32, index: u16) -> Result<SnapshotDay, String> {
        self.ensure_reading(token).map_err(ReadFailure::message)?;
        let state = &self.inbox().snapshot;
        if let Some(day) = state.lock().await.day
            && day.token == token
            && day.index == index
        {
            return Ok(day);
        }
        let mut payload = [0; 6];
        payload[..4].copy_from_slice(&token.to_le_bytes());
        payload[4..].copy_from_slice(&index.to_le_bytes());
        let response = self
            .command(
                FrameType::HistoryExportDay,
                &payload,
                FrameType::LogDay,
                None,
            )
            .await
            .map_err(ControlFailure::message)?;
        let details = LogDayPayload::decode(response.payload())
            .map_err(|_| batch_error(BatchError::Malformed))?;
        let day = SnapshotDay {
            token,
            index,
            profile: response.profile_id(),
            details,
        };
        state.lock().await.day = Some(day);
        Ok(day)
    }

    /// 在 `token` 已暂停、取消或链路已断开时返回停止错误。
    fn ensure_reading(&self, token: u32) -> Result<(), ReadFailure> {
        self.inbox()
            .stop
            .borrow()
            .and_then(|stop| stop.error_for(token))
            .map_or(Ok(()), |reason| Err(ReadFailure::Stopped(reason)))
    }

    /// 读取 `request` 的记录范围，并用 `report` 报告临时接收进度。
    /// 按 `purpose` 的次数上限重读可恢复的错误；快照失效、越界或主动停止时立即返回错误。
    async fn read_batch(
        &self,
        mut request: BatchRequest,
        purpose: HistoryUse,
        report: impl Fn(u8) + Sync,
    ) -> Result<Vec<StoredLogPayload>, String> {
        let max_retries = match purpose {
            HistoryUse::Export => EXPORT_BATCH_RETRIES,
            HistoryUse::List => 1,
        };
        let mut retries = 0;
        loop {
            match self.receive_batch(request, &report).await {
                Ok(records) => return Ok(records),
                Err(error) if retries < max_retries && error.retryable() => {
                    self.ensure_reading(request.token)
                        .map_err(ReadFailure::message)?;
                    retries += 1;
                    diagnostics::record(
                        "WARN",
                        "history_export.batch_retry",
                        json!({
                            "batch": request.batch, "retry": retries, "max_retries": max_retries,
                            "detail": error.message(),
                        }),
                    );
                }
                Err(error) => return Err(error.message()),
            }
            report(0);
            self.close_snapshot(request.token).await?;
            self.ensure_reading(request.token)
                .map_err(ReadFailure::message)?;
            let limit = self
                .open_snapshot(request.token, true, purpose)
                .await
                .map_err(ControlFailure::message)?;
            if request.count > limit {
                return Err(batch_error(BatchError::Range));
            }
            request.batch = request.batch.wrapping_add(1).max(1);
        }
    }

    /// 为 `purpose` 读取快照目录 `day` 内从 `high_index` 起的 `count` 条倒序记录。
    /// `report` 接收当前批次的完整条数。记录或批次完整性校验失败时返回错误。
    async fn read_records(
        &self,
        purpose: HistoryUse,
        day: SnapshotDay,
        high_index: u32,
        count: u8,
        report: impl Fn(u8) + Sync,
    ) -> Result<impl Iterator<Item = HistoricalLogDto>, String> {
        let request = BatchRequest {
            token: day.token,
            batch: (uuid::Uuid::new_v4().as_u128() as u32).max(1),
            key: day.details.date_yyyymmdd,
            high_index,
            count,
        };
        let records = self.read_batch(request, purpose, report).await?;
        Ok(records
            .into_iter()
            .enumerate()
            .map(move |(offset, stored)| {
                historical_log(
                    day.profile,
                    day.details.date_yyyymmdd,
                    high_index - offset as u32,
                    stored,
                )
            }))
    }

    /// 从 `request` 指定的设备范围收集恰好一批通过完整性校验的倒序记录。
    /// `report` 接收当前批次已解码的完整记录数，仅供界面显示。
    /// 链路失败、用户停止、快照变化和分片协议错误均返回错误。
    async fn receive_batch(
        &self,
        request: BatchRequest,
        report: impl Fn(u8),
    ) -> Result<Vec<StoredLogPayload>, ReadFailure> {
        self.ensure_reading(request.token)?;
        let inbox = self.inbox();
        let mut responses = inbox.frames.subscribe();
        let mut cancellation = inbox.stop.subscribe();
        let (profile, seq) = self
            .send(FrameType::HistoryExportRead, &request.payload())
            .await
            .map_err(ReadFailure::Transport)?;
        let mut decoder = BatchDecoder::new(profile, request);
        let mut credit = CREDIT_WINDOW;
        let mut fragments = 0_u16;
        let mut deadline = Instant::now() + BATCH_IDLE_TIMEOUT;
        let mut reported_records = 0;

        loop {
            // 只在等接收时响应取消。已开始的 BLE 写入须发完整帧才能接着发送 CLOSE。
            let canceled = wait_for_stop(&mut cancellation, request.token);
            let next = timeout_at(
                deadline,
                select(Box::pin(canceled), Box::pin(responses.recv())),
            )
            .await
            .map_err(|_| {
                diagnostics::record("WARN", "history_export.batch_idle", json!({
                    "profile": profile, "seq": seq, "batch": request.batch,
                    "requested_records": request.count, "received_fragments": fragments,
                    "complete_records": decoder.complete_record_count(), "remaining_credit": credit,
                }));
                ReadFailure::Transport("等待日志导出批次超时".to_string())
            })?;
            let frame = match next {
                Either::Left((reason, _)) => {
                    return Err(ReadFailure::Stopped(reason));
                }
                Either::Right((frame, _)) => frame.map_err(|_| {
                    ReadFailure::Transport("接收日志导出批次时发生丢包".to_string())
                })?,
            };
            if frame.profile_id() != profile || frame.seq() != seq {
                continue;
            }
            match decoder.push(&frame).map_err(ReadFailure::Protocol)? {
                BatchProgress::Ignored => continue,
                BatchProgress::Complete(records) => return Ok(records),
                BatchProgress::Data => {
                    fragments += 1;
                    let count = decoder.complete_record_count();
                    if count != reported_records {
                        report(count);
                        reported_records = count;
                    }
                    credit -= 1;
                    if credit == CREDIT_WINDOW / 2 {
                        self.send(
                            FrameType::HistoryExportCredit,
                            &request.credit(CREDIT_WINDOW - credit),
                        )
                        .await
                        .map_err(ReadFailure::Transport)?;
                        credit = CREDIT_WINDOW;
                    }
                    deadline = Instant::now() + BATCH_IDLE_TIMEOUT;
                }
            }
        }
    }
}

/// 用 `error` 的协议状态返回可供诊断与导出控制器使用的错误文本。
fn batch_error(error: BatchError) -> String {
    match error {
        BatchError::Expired => SNAPSHOT_EXPIRED,
        BatchError::Malformed => "设备返回的日志导出批次不完整或格式不正确",
        BatchError::Range => "设备拒绝超出快照范围的日志导出请求",
        BatchError::Unavailable => "设备繁忙或无法读取日志存储",
    }
    .to_string()
}

/// 从 `ble` 或 `wifi` 选择 `request` 指定的链路，打开或恢复快照。
/// `context` 用于关联诊断，成功返回固件声明的最大批次，设备或链路失败时返回错误。
pub(crate) async fn open(
    ble: &DesktopBleState,
    wifi: &DesktopWifiState,
    request: OpenRequest,
    context: Option<diagnostics::Context>,
) -> Result<u8, String> {
    diagnostics::operation("wireless_open_history_export", context, false, async {
        let link = Link::resolve(ble, wifi, &request.target).await?;
        link.begin_history_request(request.request_id);
        let _guard = link.operation().lock().await;
        let token = request.target.token;
        let inbox = link.inbox();
        link.ensure_reading(token).map_err(ReadFailure::message)?;
        link.close_pending_snapshot().await?;
        let already_bound = {
            let mut state = inbox.snapshot.lock().await;
            if state.export_token.is_some_and(|current| current != token) {
                return Err(batch_error(BatchError::Unavailable));
            }
            // 设备可能已处理 OPEN，即使未收到 OPENED，也要保护占用直到 CLOSE。
            state.export_token.replace(token).is_some()
        };
        let limit = match link
            .open_snapshot(token, request.resume, HistoryUse::Export)
            .await
        {
            Ok(limit) => limit,
            Err(error) => {
                if !already_bound && error.rejected_by_device() {
                    inbox.snapshot.lock().await.export_token = None;
                }
                return Err(error.message());
            }
        };
        inbox.snapshot.lock().await.day = None;
        Ok(limit)
    })
    .await
}

/// 从 `ble` 或 `wifi` 上的 `request` 快照范围读取、解码并筛选一批，向 `app` 报告进度。
/// `context` 用于关联诊断，成功返回记录、下一游标和扫描数，无法读取完整批次时返回错误。
pub(crate) async fn read(
    app: EventSink,
    ble: &DesktopBleState,
    wifi: &DesktopWifiState,
    request: ReadRequest,
    context: Option<diagnostics::Context>,
) -> Result<HistoryPageDto, String> {
    diagnostics::operation("wireless_read_history_export", context, false, async {
        let link = Link::resolve(ble, wifi, &request.target).await?;
        let _guard = link.operation().lock().await;
        if link.inbox().snapshot.lock().await.export_token != Some(request.target.token) {
            // 同地址重连只会丢失本地绑定。设备仍可能接受原 token 的恢复 OPEN。
            return Err("日志导出连接已变更，请继续导出".to_string());
        }
        read_page(&link, request, &app).await
    })
    .await
}

/// 取消 `ble` 或 `wifi` 上 `target` 的当前传输，设备保留快照。
/// `context` 用于关联诊断，成功返回空值，连接或设备错误向调用方传播。
pub(crate) async fn close(
    ble: &DesktopBleState,
    wifi: &DesktopWifiState,
    target: Target,
    context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("wireless_close_history_export", context, false, async {
        let link = Link::resolve(ble, wifi, &target).await?;
        link.inbox().stop.send_if_modified(|stop| {
            if matches!(stop, Some(Stop::Disconnected)) {
                return false;
            }
            *stop = Some(Stop::Snapshot(target.token));
            true
        });
        let _guard = link.operation().lock().await;
        let owns_close = {
            let mut state = link.inbox().snapshot.lock().await;
            if state.export_token == Some(target.token) {
                state.export_token = None;
                state.pending_close = Some(target.token);
                state.day = None;
            }
            state.pending_close == Some(target.token)
        };
        let result = if owns_close {
            match link.close_pending_snapshot().await {
                Err(_) if !matches!(*link.inbox().stop.borrow(), Some(Stop::Disconnected)) => {
                    link.close_pending_snapshot().await
                }
                result => result,
            }
        } else {
            Ok(())
        };
        // 旧读取已停止；未确认的设备绑定仍由 pending_close 保管。
        link.inbox().stop.send_if_modified(|stop| {
            if matches!(stop, Some(Stop::Snapshot(stopped)) if *stopped == target.token) {
                *stop = None;
                return true;
            }
            false
        });
        result
    })
    .await
}

/// 从 `ble` 或 `wifi` 的 `request` 会话读取列表，`context` 用于关联诊断。
/// 返回筛选后的一页日志。打开、读取或关闭快照失败时返回错误。
pub(crate) async fn read_list(
    ble: &DesktopBleState,
    wifi: &DesktopWifiState,
    request: ListRequest,
    context: Option<diagnostics::Context>,
) -> Result<HistoryPageDto, String> {
    diagnostics::operation("wireless_read_history_list_batch", context, true, async {
        let link = Link::resolve_session(ble, wifi, &request.transport, &request.address).await?;
        link.begin_history_request(request.request_id);
        let _guard = link.operation().lock().await;
        link.ensure_list_current(request.request_id)?;
        let inbox = link.inbox();
        if inbox.snapshot.lock().await.export_token.is_some() {
            return Err(batch_error(BatchError::Unavailable));
        }
        let token = (uuid::Uuid::new_v4().as_u128() as u32).max(1);
        link.ensure_reading(token).map_err(ReadFailure::message)?;
        link.close_pending_snapshot().await?;
        link.ensure_list_current(request.request_id)?;
        {
            let mut state = inbox.snapshot.lock().await;
            state.day = None;
            // 响应丢失时设备可能已打开快照，发出 OPEN 前保留关闭所需的标识。
            state.pending_close = Some(token);
        }
        let request_id = request.request_id;
        let page = match link.open_snapshot(token, false, HistoryUse::List).await {
            Ok(limit) => read_list_page(&link, token, limit, request).await,
            Err(error) if error.rejected_by_device() => {
                inbox.snapshot.lock().await.pending_close = None;
                return Err(error.message());
            }
            Err(error) => Err(error.message()),
        };

        // 每次查询只在读取期间持有快照。新分页请求和导出等到 CLOSE 完成才使用此链路。
        let closed = link.close_pending_snapshot().await;
        if let Err(reason) = &closed {
            diagnostics::event("WARN", "history_list.close_failed", reason);
        }
        let page = page?;
        closed?;
        link.ensure_list_current(request_id)?;
        Ok(page)
    })
    .await
}

/// 返回 `link` 上 `token`、`request_id` 对应的 `cursor` 目录。
/// 若目录索引已移动，按日期找回原位置；游标日期被删除或请求过期时返回错误。
async fn list_day(
    link: &Link,
    token: u32,
    request_id: u64,
    cursor: &HistoryCursorDto,
) -> Result<Option<SnapshotDay>, String> {
    link.ensure_list_current(request_id)?;
    let current = link.snapshot_day(token, cursor.day_index).await?;
    link.ensure_list_current(request_id)?;
    let accepts = |day: SnapshotDay| {
        day.details.valid
            && day.index < day.details.total_days
            && if let Some(date) = cursor.date_yyyymmdd {
                day.details.date_yyyymmdd == date
            } else {
                cursor
                    .before_date_yyyymmdd
                    .is_none_or(|date| day.details.date_yyyymmdd < date)
            }
    };
    if accepts(current) {
        return Ok(Some(current));
    }
    if cursor.date_yyyymmdd.is_some() || cursor.before_date_yyyymmdd.is_some() {
        for index in 0..current.details.total_days {
            if index == cursor.day_index {
                continue;
            }
            let candidate = link.snapshot_day(token, index).await?;
            link.ensure_list_current(request_id)?;
            if accepts(candidate) {
                return Ok(Some(candidate));
            }
        }
        if cursor.date_yyyymmdd.is_some() {
            return Err("日志分页位置已被设备保留策略移除，请重新查询".to_string());
        }
    }
    if current.details.valid && current.index >= current.details.total_days {
        return Err(batch_error(BatchError::Malformed));
    }
    Ok(None)
}

/// 在 `link` 上用 `token` 和设备协商的 `limit` 履行一次分页 `request`。
/// 返回匹配记录、实际使用的扫描条数和下一游标；设备数据变更、协议失败或查询过期时返回错误。
async fn read_list_page(
    link: &Link,
    token: u32,
    limit: u8,
    request: ListRequest,
) -> Result<HistoryPageDto, String> {
    let mut cursor = request.cursor.unwrap_or_default();
    let page_size = request.page_size.clamp(1, u32::from(MAX_BATCH_RECORDS));
    let scan_size = request.scan_size.clamp(1, u32::from(MAX_BATCH_RECORDS));
    let mut skip_records = request.skip_records;
    let mut records = Vec::with_capacity(page_size as usize);
    let mut scanned_records = 0;
    link.ensure_list_current(request.request_id)?;
    let profile = link.snapshot_day(token, cursor.day_index).await?.profile;
    let date_buckets = has_date_buckets(profile);
    validate_history_filters(profile, &request.filters)?;
    let record_filters = !matches!(request.filters.level.as_str(), "" | "all")
        || request.filters.module_id.is_some()
        || request.filters.event_code.is_some();
    if skip_records != 0 && (!date_buckets || record_filters) {
        return Err("目录定位仅支持日期筛选，目录计数必须从头开始".to_string());
    }
    let filter_dates_in_records = !date_buckets
        && (!request.filters.start_date.is_empty() || !request.filters.end_date.is_empty());
    while let Some(snapshot) = list_day(link, token, request.request_id, &cursor).await? {
        let day = snapshot.details;
        if date_buckets && past_start(day.date_yyyymmdd, &request.filters.start_date) {
            break;
        }
        let next_day = (snapshot.index + 1 < day.total_days).then(|| HistoryCursorDto {
            day_index: snapshot.index + 1,
            before_date_yyyymmdd: Some(day.date_yyyymmdd),
            ..Default::default()
        });
        if !date_buckets
            || matches(
                day.date_yyyymmdd,
                &request.filters.start_date,
                &request.filters.end_date,
            )
        {
            // 新写入的记录可以增加设备条数，但现有页的物理索引仍以原目录条数为准。
            let snapshot_count = cursor.snapshot_record_count.unwrap_or(day.record_count);
            if day.record_count < snapshot_count || cursor.record_offset > snapshot_count {
                return Err("日志日期内容已变化，请重新查询".to_string());
            }
            let skipped = skip_records.min(snapshot_count - cursor.record_offset);
            skip_records -= skipped;
            cursor.record_offset += skipped;
            while cursor.record_offset < snapshot_count {
                link.ensure_list_current(request.request_id)?;
                // 记录筛选每次最多读取一页，避免只差一条匹配时退化为逐条查询。
                let batch_size = if record_filters || filter_dates_in_records {
                    page_size
                } else {
                    page_size - records.len() as u32
                };
                let count = (snapshot_count - cursor.record_offset)
                    .min(u32::from(limit))
                    .min(scan_size - scanned_records)
                    .min(batch_size);
                let batch = link
                    .read_records(
                        HistoryUse::List,
                        snapshot,
                        snapshot_count - 1 - cursor.record_offset,
                        count as u8,
                        |_| {},
                    )
                    .await?;
                link.ensure_list_current(request.request_id)?;
                for record in batch {
                    cursor.record_offset += 1;
                    scanned_records += 1;
                    if history_matches(&record, &request.filters) {
                        records.push(record);
                    }
                    if records.len() as u32 == page_size || scanned_records == scan_size {
                        // 设备可能多返回了批内记录。游标停在最后实际用于本页的记录之后。
                        let next_cursor = if cursor.record_offset < snapshot_count {
                            cursor.day_index = snapshot.index;
                            cursor.date_yyyymmdd = Some(day.date_yyyymmdd);
                            cursor.snapshot_record_count = Some(snapshot_count);
                            Some(cursor)
                        } else {
                            next_day
                        };
                        return Ok(HistoryPageDto {
                            records,
                            next_cursor,
                            scanned_records,
                            counted_records: None,
                        });
                    }
                }
            }
        }
        let Some(next_day) = next_day else {
            break;
        };
        cursor = next_day;
    }
    Ok(HistoryPageDto {
        records,
        next_cursor: None,
        scanned_records,
        counted_records: None,
    })
}

/// 读取 `link` 上 `request` 指定的冻结日期目录和批次，通过 `app` 发送读取进度。
/// 返回首个有记录可读的批次，或结束时返回空页；设备拒绝或响应非法时返回错误。
async fn read_page(
    link: &Link,
    request: ReadRequest,
    app: &EventSink,
) -> Result<HistoryPageDto, String> {
    let mut cursor = request.cursor.unwrap_or_default();
    let limit = u32::from(request.limit.clamp(1, MAX_BATCH_RECORDS));

    loop {
        link.ensure_reading(request.target.token)
            .map_err(ReadFailure::message)?;
        let snapshot = link
            .snapshot_day(request.target.token, cursor.day_index)
            .await?;
        let profile = snapshot.profile;
        validate_history_filters(profile, &request.filters)?;
        let day = snapshot.details;
        if !day.valid {
            if cursor.day_index < day.total_days || cursor.date_yyyymmdd.is_some() {
                return Err("日志日期内容已变化，请重新查询".to_string());
            }
            break;
        }
        if cursor.day_index >= day.total_days
            || cursor
                .date_yyyymmdd
                .is_some_and(|date| date != day.date_yyyymmdd)
            || cursor
                .snapshot_record_count
                .is_some_and(|count| count != day.record_count)
            || cursor.record_offset > day.record_count
        {
            return Err("日志日期内容已变化，请重新查询".to_string());
        }
        if has_date_buckets(profile) && past_start(day.date_yyyymmdd, &request.filters.start_date) {
            break;
        }

        let next_day = (cursor.day_index + 1 < day.total_days).then(|| HistoryCursorDto {
            day_index: cursor.day_index + 1,
            ..Default::default()
        });
        let count = (day.record_count - cursor.record_offset).min(limit);
        if count != 0
            && (!has_date_buckets(profile)
                || matches(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                    &request.filters.end_date,
                ))
        {
            let high_index = day.record_count - 1 - cursor.record_offset;
            let records = link
                .read_records(
                    HistoryUse::Export,
                    snapshot,
                    high_index,
                    count as u8,
                    |received| {
                        let _ = app.emit(
                            "wireless-history-export-progress",
                            json!({
                                "requestId": request.request_id, "received": received,
                            }),
                        );
                    },
                )
                .await?
                .filter(|record| history_matches(record, &request.filters))
                .collect();
            cursor.record_offset += count;
            let next_cursor = if cursor.record_offset < day.record_count {
                cursor.date_yyyymmdd = Some(day.date_yyyymmdd);
                cursor.snapshot_record_count = Some(day.record_count);
                Some(cursor)
            } else {
                next_day
            };
            return Ok(HistoryPageDto {
                records,
                next_cursor,
                scanned_records: count,
                counted_records: None,
            });
        }
        let Some(next_day) = next_day else {
            break;
        };
        cursor = next_day;
    }
    Ok(HistoryPageDto {
        records: Vec::new(),
        next_cursor: None,
        scanned_records: 0,
        counted_records: None,
    })
}
