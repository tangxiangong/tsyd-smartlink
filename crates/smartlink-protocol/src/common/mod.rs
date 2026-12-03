//! 产品共用的带类型帧、会话、配网及设备日志协议。

mod archive;
mod battery;
pub mod device;
mod events;
mod frame;
pub mod history;
/// 无线历史导出的批次编码与校验。
pub mod history_export;
mod log_storage;
pub mod serial;
mod session;
pub mod wifi;

pub use crate::common::device::{
    MAGIC, MAX_FRAME_LEN, MAX_PAYLOAD_LEN, MIN_FRAME_LEN, VERSION_MAJOR, VERSION_MINOR,
    crc16_modbus,
};
pub use crate::devices::{
    cpr::PROFILE_ID as CPR_PROFILE_ID, infusion::PROFILE_ID as INFUSION_PROFILE_ID,
    injection::PROFILE_ID as INJECTION_PROFILE_ID,
};
pub use archive::{
    StoredLogLevel, StoredLogPayload, stored_log_index, supports_history_event,
    supports_history_module,
};
pub use battery::{BatteryChargeState, BatteryPayload};
pub use events::{AlarmLifecycle, LogLevel};
pub use frame::{FrameType, ProductFrame, ProductFrameStreamDecoder, ProtocolError, decode_frame};
pub use log_storage::{LogDayPayload, LogModuleUsagePayload, LogStoragePayload};
pub use session::{HelloAckPayload, SessionCloseReason};
pub use wifi::provisioning::{
    SetupAuthChallengePayload, setup_auth_proof_frame, wifi_onboarding_cancel_frame,
    wifi_provision_ack_frame,
};

pub(crate) fn read_u16_le(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

pub(crate) fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}
