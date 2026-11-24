//! 心肺复苏机状态、目标、样本、使用时长和报警记录。
pub(crate) mod alarms;
pub(crate) mod archive;
mod events;
mod optical_alarm;
pub(crate) mod telemetry;
pub use events::{LogEventPayload, SUPPORTED_LOG_EVENT_CODES};
pub use telemetry::{
    CprMode, DeviceRunState, StatusPayload, StreamSamplePayload, TargetsPayload, UsageTimeDetails,
    UsageTimePage,
};
pub const LOG_MODULE_COUNT: usize = 7;
pub const PROFILE_ID: u16 = 1;
