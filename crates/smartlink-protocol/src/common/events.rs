//! 日志级别和报警生命周期。
use super::ProtocolError;
use serde::Serialize;
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AlarmLifecycle {
    Active,
    Transient,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Warn,
    Error,
}

impl TryFrom<u8> for LogLevel {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, ProtocolError> {
        match value {
            1 => Ok(Self::Warn),
            2 => Ok(Self::Error),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }
}
