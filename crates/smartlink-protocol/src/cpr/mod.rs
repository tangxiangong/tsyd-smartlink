//! 心肺复苏机、输液泵和注射泵共用的 SmartLink 产品协议入口。

mod alarms;
mod frame;
mod logs;
mod optical_alarm;
mod session;
mod telemetry;

pub use crate::device::{
    MAGIC, MAX_FRAME_LEN, MAX_PAYLOAD_LEN, MIN_FRAME_LEN, VERSION_MAJOR, VERSION_MINOR,
    crc16_modbus,
};

pub const CPR_PROFILE_ID: u16 = 1;
pub const INFUSION_PROFILE_ID: u16 = 2;
pub const INJECTION_PROFILE_ID: u16 = 3;

pub use frame::{CprFrame, CprFrameStreamDecoder, FrameType, ProtocolError, decode_frame};
pub use logs::{
    AlarmLifecycle, InjectionLogDetail, InjectionLogDetailDto, LOG_MODULE_COUNT, LogDayPayload,
    LogEventPayload, LogLevel, LogModuleUsagePayload, LogStoragePayload, SUPPORTED_LOG_EVENT_CODES,
    StoredLogLevel, StoredLogPayload, stored_log_index,
};
pub use session::{
    HelloAckPayload, SessionCloseReason, SetupAuthChallengePayload, setup_auth_proof_frame,
    wifi_onboarding_cancel_frame, wifi_provision_ack_frame,
};
pub use telemetry::{
    BatteryChargeState, BatteryPayload, CprMode, DeviceRunState, StatusPayload,
    StreamSamplePayload, TargetsPayload, UsageTimeDetails, UsageTimePage,
};

fn read_u16_le(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}
