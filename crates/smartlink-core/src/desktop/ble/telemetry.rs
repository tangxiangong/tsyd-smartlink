//! 将实时状态、报警、电池和运行时长映射为桌面事件与查询结果。

use std::time::Duration;

use btleplug::{
    api::{Characteristic, Peripheral as _, WriteType},
    platform::Peripheral,
};
use serde::Serialize;
use tokio::sync::Mutex;
use tokio::time::timeout;

use smartlink_protocol::{
    common::{
        AlarmLifecycle, BatteryPayload, CPR_PROFILE_ID, FrameType, INFUSION_PROFILE_ID, LogLevel,
        ProductFrame, SessionCloseReason,
    },
    devices::cpr::{
        CprMode, DeviceRunState, LogEventPayload, StatusPayload, StreamSamplePayload,
        TargetsPayload, UsageTimeDetails, UsageTimePage,
    },
};

use super::session::{emit_connection_state, emit_remote_closing};
use super::transport::RESPONSE_RETRIES;
use super::{DesktopBleSession, EventSink};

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

impl DesktopBleSession {
    pub(super) async fn get_status(
        &self,
        peripheral_id: &str,
    ) -> Result<Option<BleStatusEvent>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let response = self
            .send_frame_and_wait(FrameType::GetStatus, &[FrameType::Status])
            .await?;
        decode_status_snapshot(&format!("ble:{peripheral_id}"), &response)
    }

    pub(super) async fn get_battery(
        &self,
        _peripheral_id: &str,
    ) -> Result<BleBatteryDetails, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let response = self
            .send_frame_and_wait(FrameType::GetBattery, &[FrameType::Battery])
            .await?;
        let battery = BatteryPayload::decode(response.payload())
            .map_err(|error| format!("无法解码电池详情响应：{error:?}"))?;
        Ok(battery_details(battery))
    }

    pub(super) async fn get_usage_time(&self) -> Result<UsageTimeDetails, String> {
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
}

pub(super) async fn emit_decoded_frame(
    app: &EventSink,
    peripheral: &Peripheral,
    rx_characteristic: &Characteristic,
    write_type: WriteType,
    write_gate: &Mutex<()>,
    frame: &ProductFrame,
) {
    let peripheral_id = peripheral.id().to_string();
    let session_id = format!("ble:{peripheral_id}");
    if matches!(
        frame.profile_id(),
        smartlink_protocol::common::INFUSION_PROFILE_ID
            | smartlink_protocol::common::INJECTION_PROFILE_ID
    ) {
        match frame.frame_type() {
            FrameType::LogEvent => {
                if let Ok(ack) = ProductFrame::new_for_profile(
                    frame.profile_id(),
                    FrameType::LogAck,
                    frame.seq(),
                    &[],
                ) {
                    let _write = write_gate.lock().await;
                    let _ = peripheral
                        .write(rx_characteristic, &ack.encode(), write_type)
                        .await;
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
                        let _write = write_gate.lock().await;
                        let encoded = ack.encode();
                        let _ = timeout(
                            Duration::from_millis(250),
                            peripheral.write(rx_characteristic, &encoded, write_type),
                        )
                        .await;
                    }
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
                        "warning",
                        Some(&peripheral_id),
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
                    "warning",
                    Some(&peripheral_id),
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
                    "warning",
                    Some(&peripheral_id),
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
                    "warning",
                    Some(&peripheral_id),
                    Some(&format!("无法解码目标帧：{error:?}")),
                );
            }
        },
        FrameType::LogEvent => match LogEventPayload::decode(frame.payload()) {
            Ok(log) => {
                let _ = app.emit("ble-log-event", log_event(&session_id, log));
                if let Ok(ack) = ProductFrame::new_for_profile(
                    frame.profile_id(),
                    FrameType::LogAck,
                    frame.seq(),
                    &[],
                ) {
                    let _write = write_gate.lock().await;
                    let _ = peripheral
                        .write(rx_characteristic, &ack.encode(), write_type)
                        .await;
                }
            }
            Err(error) => {
                let _ = emit_connection_state(
                    app,
                    "warning",
                    Some(&peripheral_id),
                    Some(&format!("无法解码日志帧：{error:?}")),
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
                    let _write = write_gate.lock().await;
                    let encoded = ack.encode();
                    let _ = timeout(
                        Duration::from_millis(250),
                        peripheral.write(rx_characteristic, &encoded, write_type),
                    )
                    .await;
                }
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
                    "warning",
                    Some(&peripheral_id),
                    Some(&format!("无法解码设备关闭通知：{error:?}")),
                );
            }
        },
        _ => {}
    }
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
    response: &ProductFrame,
) -> Result<Option<BleStatusEvent>, String> {
    // 输液泵从通用 device-frame 事件解码状态帧，按 CPR 解析会导致可信设备重连在握手阶段失败。
    if matches!(
        response.profile_id(),
        INFUSION_PROFILE_ID | smartlink_protocol::common::INJECTION_PROFILE_ID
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

#[cfg(test)]
mod tests {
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
            decode_status_snapshot("ble:device-1", &frame)
                .unwrap()
                .is_none()
        );
    }
}
