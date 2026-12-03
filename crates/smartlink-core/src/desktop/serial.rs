//! 管理串口会话、设备日志查询和串口错误事件。

use crate::desktop::host::EventSink;
use crate::desktop::wifi::{
    HistoryPageDto, LogStorageDto, WifiHistoryPageRequest, historical_log, history_matches,
    log_storage_dto, validate_history_filters,
};
use serde::{Deserialize, Serialize};
use smartlink_protocol::{
    common::serial::{self, Decoder},
    common::{LogDayPayload, LogModuleUsagePayload, LogStoragePayload},
};
use smartlink_storage::diagnostics;
use std::{
    collections::HashMap,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Mutex,
    time::timeout,
};
use tokio_serial::{SerialPortBuilderExt, SerialStream};
use zeroize::Zeroizing;
const HISTORY_SCAN_BATCH_MAX: u32 = 50;
#[derive(Default)]
pub struct DesktopSerialState {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}
struct Port {
    stream: SerialStream,
    seq: u16,
}
struct Session {
    port: Mutex<Option<Port>>,
    profile: u16,
    port_name: String,
    id: String,
    app: EventSink,
    alive: AtomicBool,
    generation: AtomicU64,
    operation: Mutex<()>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    port_name: String,
    profile_id: u16,
    pairing_pin: String,
}
impl Drop for ConnectRequest {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.pairing_pin.zeroize();
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    id: String,
    port_name: String,
    profile_id: u16,
    firmware: String,
    product_number: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConnectionEvent {
    session_id: String,
    state: &'static str,
}

/// Reads a history page and optionally reports the number of validated records scanned.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialHistoryPageRequest {
    /// Common page and cursor arguments, sent at the top level of the request.
    #[serde(flatten)]
    page: WifiHistoryPageRequest,
    /// Emits incremental scans for exports, including records excluded by filters.
    #[serde(default)]
    report_progress: bool,
}

pub async fn serial_ports(
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<String>, String> {
    diagnostics::operation("serial_ports", diagnostic_context, false, async {
        crate::desktop::host::async_runtime::spawn_blocking(|| {
            tokio_serial::available_ports()
                .map(|ports| {
                    ports
                        .into_iter()
                        .map(|port| port.port_name)
                        .filter(|port_name| !is_hidden_serial_port(port_name))
                        .collect()
                })
                .map_err(|e| format!("无法枚举串口：{e}"))
        })
        .await
        .map_err(|e| e.to_string())?
    })
    .await
}

#[cfg(target_os = "macos")]
fn is_hidden_serial_port(port_name: &str) -> bool {
    let Some(device_name) = port_name.rsplit('/').next() else {
        return false;
    };
    device_name == "tty"
        || device_name.starts_with("tty.")
        || matches!(
            device_name,
            "cu.debug-console" | "cu.Bluetooth-Incoming-Port"
        )
}

#[cfg(not(target_os = "macos"))]
fn is_hidden_serial_port(_port_name: &str) -> bool {
    false
}
impl Session {
    fn failed(&self) {
        diagnostics::record(
            "WARN",
            "serial.disconnected",
            serde_json::json!({"session_id": self.id, "port": self.port_name, "reason": "request_failed"}),
        );
        if self.alive.swap(false, Ordering::SeqCst) {
            let _ = self.app.emit(
                "serial-connection-state",
                ConnectionEvent {
                    session_id: format!("serial:{}", self.id),
                    state: "disconnected",
                },
            );
        }
    }
    fn history_request_is_current(&self, id: u64) -> bool {
        self.alive.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == id
    }
    async fn request(&self, op: u8, payload: &[u8]) -> Result<Vec<u8>, String> {
        let mut guard = self.port.lock().await;
        let port = guard.as_mut().ok_or("串口已断开")?;
        if op != 3 && !self.alive.load(Ordering::SeqCst) {
            return Err("串口已断开".into());
        }
        let started = std::time::Instant::now();
        let result = exchange(port, self.profile, op, payload).await;
        if let Err(error) = &result {
            diagnostics::record(
                "ERROR",
                "serial.request.failed",
                serde_json::json!({"session_id": self.id, "port": self.port_name, "profile_id": self.profile, "op": op, "seq": port.seq, "elapsed_ms": started.elapsed().as_millis(), "error": error}),
            );
        }
        if result.is_err() {
            *guard = None;
            self.failed();
        }
        result
    }
    async fn request_history_day(&self, index: u16) -> Result<LogDayPayload, String> {
        let bytes = self.request(4, &index.to_le_bytes()).await?;
        LogDayPayload::decode(&bytes).map_err(|_| "设备历史日期格式不正确".into())
    }
    async fn load_log_storage(&self) -> Result<LogStorageDto, String> {
        let _operation = self.operation.lock().await;
        let bytes = self.request(6, &[]).await?;
        let storage = LogStoragePayload::decode(&bytes).map_err(|_| "设备存储信息格式不正确")?;
        let usage = if self.profile == 3 {
            LogModuleUsagePayload {
                module_records: Vec::new(),
            }
        } else {
            LogModuleUsagePayload::decode_for_profile(self.profile, &self.request(7, &[]).await?)
                .map_err(|_| "设备模块占用格式不正确")?
        };
        Ok(log_storage_dto(storage, usage))
    }
    /// Reads `request` using the shared page semantics. If `report_progress` is set,
    /// emits a scan count after each validated record. Returns the page and its
    /// continuation or an error on cancellation, invalid data, or device failure.
    async fn load_history_page(
        &self,
        request: WifiHistoryPageRequest,
        report_progress: bool,
    ) -> Result<HistoryPageDto, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.profile;
        validate_history_filters(profile_id, &request.filters)?;
        if !self.history_request_is_current(request.request_id) {
            return Err("日志查询已被新的请求取消".to_string());
        }
        if (request.count_only || request.skip_records > 0)
            && (!smartlink_protocol::common::history::has_date_buckets(profile_id)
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
            if smartlink_protocol::common::history::has_date_buckets(profile_id)
                && smartlink_protocol::common::history::past_start(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                )
            {
                break;
            }
            if smartlink_protocol::common::history::has_date_buckets(profile_id)
                && !smartlink_protocol::common::history::matches(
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
                let record_index = smartlink_protocol::common::stored_log_index(
                    snapshot_record_count,
                    cursor.record_offset,
                );
                let mut payload = [0u8; 8];
                payload[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                payload[4..].copy_from_slice(&record_index.to_le_bytes());
                let raw = self.request(5, &payload).await?;
                if !self.history_request_is_current(request.request_id) {
                    return Err("日志查询已被新的请求取消".into());
                }
                let stored = serial::decode_record(profile_id, day.date_yyyymmdd, &raw)?;
                cursor.record_offset += 1;
                scanned_records = scanned_records.saturating_add(1);
                if report_progress {
                    let _ = self.app.emit(
                        "serial-history-export-progress",
                        serde_json::json!({
                            "endpoint": self.id,
                            "requestId": request.request_id,
                            "received": scanned_records,
                        }),
                    );
                }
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
}
pub async fn serial_connect(
    app: EventSink,
    state: &DesktopSerialState,
    request: ConnectRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Connected, String> {
    diagnostics::operation("serial_connect", diagnostic_context, false, async {
        let baud = match request.profile_id {
            2 => 115200,
            3 => 9600,
            _ => return Err("只支持输液泵和注射泵".into()),
        };
        if request.pairing_pin.len() != 6
            || !request.pairing_pin.bytes().all(|b| b.is_ascii_digit())
        {
            return Err("PIN_INVALID".into());
        }
        let mut sessions = state.sessions.lock().await;
        if sessions
            .values()
            .any(|s| s.port_name == request.port_name && s.alive.load(Ordering::SeqCst))
        {
            return Err("该串口已经连接".into());
        }
        sessions.retain(|_, s| s.alive.load(Ordering::SeqCst));
        diagnostics::record("INFO", "serial.port.opening", serde_json::json!({"port": request.port_name, "baud": baud, "profile_id": request.profile_id}));
        let stream = tokio_serial::new(&request.port_name, baud)
            .data_bits(tokio_serial::DataBits::Eight)
            .parity(tokio_serial::Parity::None)
            .stop_bits(tokio_serial::StopBits::One)
            .flow_control(tokio_serial::FlowControl::None)
            .open_native_async()
            .map_err(|e| format!("无法打开串口：{e}"))?;
        let id = uuid::Uuid::new_v4().to_string();
        let session = Arc::new(Session {
            port: Mutex::new(Some(Port { stream, seq: 0 })),
            profile: request.profile_id,
            port_name: request.port_name.clone(),
            id: id.clone(),
            app,
            alive: AtomicBool::new(true),
            generation: AtomicU64::new(0),
            operation: Mutex::new(()),
        });
        // Let the pump expire any partial legacy debug command before AUTH.
        // Its receive parser uses a 500 ms inter-byte timeout. Wait even when
        // another type is selected: the physical device may still be an infusion pump.
        tokio::time::sleep(Duration::from_millis(550)).await;
        diagnostics::record("INFO", "serial.auth.started", serde_json::json!({"session_id": session.id}));
        let identity = session.request(1, request.pairing_pin.as_bytes()).await?;
        if identity.len() < 4 {
            return Err("串口设备身份格式不正确".into());
        }
        let product_number = std::str::from_utf8(&identity[3..])
            .map_err(|_| "串口设备编号格式不正确")?
            .to_string();
        if product_number.len() > 24
            || !product_number.starts_with("TS-")
            || !product_number
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("串口设备编号格式不正确".into());
        }
        let result = Connected {
            id: id.clone(),
            port_name: request.port_name.clone(),
            profile_id: session.profile,
            firmware: format!("{}.{}.{}", identity[0], identity[1], identity[2]),
            product_number,
        };
        diagnostics::record("INFO", "serial.connected", serde_json::json!({"session_id": session.id, "port": session.port_name, "firmware": result.firmware, "product_number": result.product_number}));
        sessions.insert(id, session.clone());
        let weak = Arc::downgrade(&session);
        let context = diagnostics::current_context();
        crate::desktop::host::async_runtime::spawn(diagnostics::with_context(context, async move {
            loop {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let Some(session) = weak.upgrade() else { break };
                if !session.alive.load(Ordering::SeqCst) || session.request(2, &[]).await.is_err() {
                    break;
                }
            }
        }));
        Ok(result)
    })
    .await
}
async fn session(state: &DesktopSerialState, id: &str) -> Result<Arc<Session>, String> {
    state
        .sessions
        .lock()
        .await
        .get(id)
        .cloned()
        .ok_or_else(|| "串口已断开".into())
}
pub async fn serial_disconnect(
    state: &DesktopSerialState,
    id: String,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation("serial_disconnect", diagnostic_context, false, async {
        let removed = state.sessions.lock().await.remove(&id);
        if let Some(session) = removed {
            session.alive.store(false, Ordering::SeqCst);
            let _ = session.request(3, &[]).await;
            *session.port.lock().await = None;
            diagnostics::record("INFO", "serial.disconnected", serde_json::json!({"session_id": session.id, "port": session.port_name, "reason": "user_requested"}));
        }
        Ok(())
    })
    .await
}
/// Reads a history page from the serial session in `state` identified by `request`.
/// Uses `diagnostic_context` to correlate the operation. Returns a page and its
/// continuation, or an error if the requested session or page cannot be read.
pub async fn serial_load_history_page(
    state: &DesktopSerialState,
    request: SerialHistoryPageRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<HistoryPageDto, String> {
    diagnostics::operation(
        "serial_load_history_page",
        diagnostic_context,
        true,
        async {
            let SerialHistoryPageRequest {
                page,
                report_progress,
            } = request;
            let session = session(state, &page.endpoint).await?;
            session
                .generation
                .fetch_max(page.request_id, Ordering::SeqCst);
            session.load_history_page(page, report_progress).await
        },
    )
    .await
}
pub async fn serial_load_log_storage(
    state: &DesktopSerialState,
    id: String,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<LogStorageDto, String> {
    diagnostics::operation("serial_load_log_storage", diagnostic_context, true, async {
        session(state, &id).await?.load_log_storage().await
    })
    .await
}

async fn exchange(
    port: &mut Port,
    profile: u16,
    op: u8,
    payload: &[u8],
) -> Result<Vec<u8>, String> {
    port.seq = port.seq.wrapping_add(1);
    let seq = port.seq;
    let frame = Zeroizing::new(serial::encode(profile, seq, op, payload)?);
    timeout(Duration::from_secs(4), async {
        port.stream
            .write_all(&frame)
            .await
            .map_err(|e| format!("串口写入失败：{e}"))?;
        let mut decoder = Decoder::default();
        loop {
            let byte = port
                .stream
                .read_u8()
                .await
                .map_err(|e| format!("串口读取失败：{e}"))?;
            if let Some(frame) = decoder.push(byte) {
                if frame.seq != seq || frame.op != op | 0x80 {
                    continue;
                }
                if frame.profile != profile {
                    return Err("设备类型与选择不一致".into());
                }
                match frame.payload.first() {
                    Some(0) => return Ok(frame.payload[1..].to_vec()),
                    Some(1) => return Err("连接密码错误或会话已过期".into()),
                    Some(2) => return Err("设备类型与选择不一致".into()),
                    _ => return Err("设备拒绝历史查询或记录读取失败".into()),
                }
            }
        }
    })
    .await
    .unwrap_or_else(|_| Err("串口响应超时，请检查设备类型、连接线和端口".into()))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    fn tty_endpoints_and_virtual_system_ports_are_hidden() {
        assert!(is_hidden_serial_port("/dev/tty.debug-console"));
        assert!(is_hidden_serial_port("/dev/tty.Bluetooth-Incoming-Port"));
        assert!(is_hidden_serial_port("/dev/tty.usbserial-1234"));
        assert!(is_hidden_serial_port("/dev/cu.debug-console"));
        assert!(is_hidden_serial_port("/dev/cu.Bluetooth-Incoming-Port"));
        assert!(!is_hidden_serial_port("/dev/cu.usbserial-1234"));
    }
    #[test]
    fn serial_stream_ignores_noise_echo_stale_sequence_and_rejects_wrong_profile() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let (stream, mut device) = SerialStream::pair().unwrap();
                let mut port = Port { stream, seq: 0 };
                let emulator = async move {
                    let mut request = [0; 12];
                    device.read_exact(&mut request).await.unwrap();
                    device.write_all(b"debug boot\r\n").await.unwrap();
                    device.write_all(&request).await.unwrap(); // RS485 local echo
                    device
                        .write_all(&serial::encode(2, 0, 0x82, &[0]).unwrap())
                        .await
                        .unwrap();
                    let response = serial::encode(2, 1, 0x82, &[0]).unwrap();
                    for byte in response {
                        device.write_all(&[byte]).await.unwrap();
                        tokio::task::yield_now().await;
                    }
                    device.read_exact(&mut request).await.unwrap();
                    device
                        .write_all(&serial::encode(3, 2, 0x82, &[0]).unwrap())
                        .await
                        .unwrap();
                    tokio::time::sleep(Duration::from_millis(50)).await;
                };
                let client = async {
                    assert_eq!(
                        exchange(&mut port, 2, 2, &[]).await.unwrap(),
                        Vec::<u8>::new()
                    );
                    assert!(
                        exchange(&mut port, 2, 2, &[])
                            .await
                            .unwrap_err()
                            .contains("设备类型")
                    );
                };
                futures::join!(emulator, client);
            });
    }
}
