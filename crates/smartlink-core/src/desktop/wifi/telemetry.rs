//! 将设备上报帧转换为界面事件，并读取当前状态、电池详情和使用时长。

use smartlink_storage::diagnostics;
use std::{sync::Arc, time::Duration};

use serde::Serialize;
use tokio::time::timeout;

use crate::desktop::host::EventSink;
use smartlink_protocol::{
    common::{
        AlarmLifecycle, BatteryPayload, CPR_PROFILE_ID, FrameType, INFUSION_PROFILE_ID,
        INJECTION_PROFILE_ID, LogLevel, ProductFrame, SessionCloseReason,
    },
    devices::cpr::{
        CprMode, DeviceRunState, LogEventPayload, StatusPayload, StreamSamplePayload,
        TargetsPayload, UsageTimeDetails, UsageTimePage,
    },
};

use super::session::{DesktopWifiSession, WifiWriter, write_encoded_frame};

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WifiConnectionStateEvent {
    /// 产生状态变化的物理连接，发现阶段尚无标识。
    connection_id: Option<String>,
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

impl DesktopWifiSession {
    pub(super) async fn get_status(
        &self,
        endpoint: &str,
    ) -> Result<Option<TelemetryStatusEvent>, String> {
        let _operation = self.operation.lock().await;
        let response = self
            .request(FrameType::GetStatus, &[], &[FrameType::Status])
            .await?;
        decode_status_snapshot(endpoint, &response)
    }

    pub(super) async fn get_battery(&self) -> Result<TelemetryBatteryDetails, String> {
        let _operation = self.operation.lock().await;
        let response = self
            .request(FrameType::GetBattery, &[], &[FrameType::Battery])
            .await?;
        let battery = BatteryPayload::decode(response.payload())
            .map_err(|_| "设备电池详情响应格式不正确".to_string())?;
        Ok(battery_details(battery))
    }

    pub(super) async fn get_usage_time(&self) -> Result<UsageTimeDetails, String> {
        let _operation = self.operation.lock().await;
        if self.profile_id().await != CPR_PROFILE_ID {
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
}

pub(super) async fn emit_decoded_frame(
    app: &EventSink,
    endpoint: &str,
    writer: &Arc<WifiWriter>,
    frame: &ProductFrame,
    pulse_ox_trace: &mut PulseOxSampleTrace,
) {
    if matches!(
        frame.profile_id(),
        INFUSION_PROFILE_ID | INJECTION_PROFILE_ID
    ) {
        match frame.frame_type() {
            FrameType::LogEvent => {
                if let Ok(ack) = ProductFrame::new_for_profile(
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
                    if let Ok(ack) = ProductFrame::new_for_profile(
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
                    diagnostics::event(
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
                    Ok(()) if changed => diagnostics::event(
                        "DEBUG",
                        "telemetry.wifi.sample.emitted",
                        &format!("endpoint={endpoint} seq={}", frame.seq()),
                    ),
                    Ok(()) => {}
                    Err(error) => diagnostics::event(
                        "ERROR",
                        "telemetry.wifi.sample.emit_failed",
                        &format!("endpoint={endpoint} error={error}"),
                    ),
                }
            }
            Err(error) => {
                diagnostics::event(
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
                if let Ok(ack) = ProductFrame::new_for_profile(
                    frame.profile_id(),
                    FrameType::LogAck,
                    frame.seq(),
                    &[],
                ) {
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
                if let Ok(ack) = ProductFrame::new_for_profile(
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
}

#[derive(Default)]
pub(super) struct PulseOxSampleTrace {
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
            diagnostics::record(
                "INFO",
                "telemetry.wifi.stream.receiving",
                serde_json::json!({"session_id": event.session_id, "first": self.last_received.is_none()}),
            );
        }
        self.last_received = Some(now);
        self.samples += 1;
        let start = self.summary_at.get_or_insert(now);
        if now.duration_since(*start) >= Duration::from_secs(60) {
            diagnostics::record(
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
    response: &ProductFrame,
) -> Result<Option<TelemetryStatusEvent>, String> {
    // 输液泵 STATUS 由输液泵模块通过 device-frame 解码，避免套用 CPR 的状态字段。
    if matches!(
        response.profile_id(),
        INFUSION_PROFILE_ID | INJECTION_PROFILE_ID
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

pub(super) fn emit_connection_state(
    app: &EventSink,
    state: &'static str,
    endpoint: Option<&str>,
    message: Option<&str>,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            connection_id: app.connection_id.clone(),
            state,
            endpoint: endpoint.map(str::to_string),
            message: message.map(str::to_string),
            reason: None,
        },
    )
    .map_err(|error| format!("无法发送 WiFi 连接事件：{error}"))
}

pub(super) fn emit_remote_disconnect(
    app: &EventSink,
    endpoint: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            connection_id: app.connection_id.clone(),
            state: "disconnected",
            endpoint: endpoint.map(str::to_string),
            message: Some(message.to_string()),
            reason: Some(reason),
        },
    )
    .map_err(|error| format!("无法发送 WiFi 断开事件：{error}"))
}

fn emit_remote_closing(
    app: &EventSink,
    endpoint: Option<&str>,
    reason: &'static str,
    message: &str,
) -> Result<(), String> {
    app.emit(
        "wifi-connection-state",
        WifiConnectionStateEvent {
            connection_id: app.connection_id.clone(),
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
    //! 验证输液泵状态路由，以及连续相同读数的血氧日志去重。

    use super::*;

    #[test]
    fn profile_two_status_is_routed_through_device_frame() {
        let frame = ProductFrame::new_for_profile(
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
