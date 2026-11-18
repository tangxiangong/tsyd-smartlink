//! 校验实时报警事件、级别和日志目录，提供设备事件摘要。

use serde::Serialize;

use crate::cpr::alarms::{
    active_alarm_live_details_valid, log_event_label, log_event_summary, log_module_label,
};
use crate::cpr::optical_alarm::optical_alarm_live_valid;
use crate::cpr::{ProtocolError, read_u16_le};

const LOG_EVENT_PAYLOAD_LEN: usize = 8;
const LOG_EVENT_LEVEL_OFFSET: usize = 0;
const LOG_EVENT_MODULE_OFFSET: usize = 1;
const LOG_EVENT_CODE_OFFSET: usize = 2;
const LOG_EVENT_ARG0_OFFSET: usize = 4;
const LOG_EVENT_ARG1_OFFSET: usize = 6;

pub const SUPPORTED_LOG_EVENT_CODES: &[u16] = &[
    0x0101, 0x0102, 0x0103, 0x0104, 0x0105, 0x0106, 0x0107, 0x0108, 0x0109, 0x010a, 0x010b, 0x010c,
    0x010d, 0x010e, 0x010f, 0x0110, 0x0201, 0x0202, 0x0203, 0x0301, 0x0302, 0x0303, 0x0304, 0x0305,
    0x0306, 0x0401, 0x0402, 0x0403, 0x0404, 0x0405, 0x0501, 0x0502, 0x0503, 0x0601, 0x0602, 0x0603,
    0x0604, 0x0605, 0x0606, 0x0607, 0x0608, 0x0609, 0x060a, 0x060b, 0x0701, 0x0702, 0x0703, 0x0704,
    0x0705, 0x0706, 0x0707, 0x0708, 0x0709, 0x070a,
];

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogEventPayload {
    pub level: LogLevel,
    pub module: u8,
    pub code: u16,
    pub arg0: u16,
    pub arg1: u16,
}

impl LogEventPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != LOG_EVENT_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }
        let module = payload[LOG_EVENT_MODULE_OFFSET];
        let code = read_u16_le(payload, LOG_EVENT_CODE_OFFSET);
        if !(1..=7).contains(&module)
            || module != (code >> 8) as u8
            || !SUPPORTED_LOG_EVENT_CODES.contains(&code)
            || ((0x010c..=0x010e).contains(&code)
                && (!optical_alarm_live_valid(
                    read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
                    read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
                ) || (read_u16_le(payload, LOG_EVENT_ARG0_OFFSET) & 0xff) != code - 0x010b))
            || (code == 0x060b
                && !active_alarm_live_details_valid(
                    read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
                    read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
                ))
        {
            return Err(ProtocolError::InvalidPayload);
        }

        Ok(Self {
            level: LogLevel::try_from(payload[LOG_EVENT_LEVEL_OFFSET])?,
            module,
            code,
            arg0: read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
            arg1: read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code, self.arg0, self.arg1)
    }

    pub fn summary(&self) -> String {
        log_event_summary(self.code, self.arg0, self.arg1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cpr::{FrameType, StatusPayload, StoredLogPayload};

    #[test]
    fn alarm_lifecycle_serializes_with_protocol_names() {
        assert_eq!(
            serde_json::to_string(&AlarmLifecycle::Active).unwrap(),
            "\"active\""
        );
        assert_eq!(
            serde_json::to_string(&AlarmLifecycle::Transient).unwrap(),
            "\"transient\""
        );
    }

    #[test]
    fn decodes_log_event_payload() {
        let payload = [0x02, 0x05, 0x01, 0x05, 0x34, 0x12, 0x78, 0x56];

        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.level, LogLevel::Error);
        assert_eq!(log.module, 0x05);
        assert_eq!(log.code, 0x0501);
        assert_eq!(log.arg0, 0x1234);
        assert_eq!(log.arg1, 0x5678);
        assert_eq!(log.module_label(), "无线通信");
        assert_eq!(log.event_label(), "无线链路状态");
        assert_eq!(log.summary(), "无线外设已连接");

        let fault =
            LogEventPayload::decode(&[0x02, 0x05, 0x02, 0x05, 0x07, 0x03, 0x0A, 0x01]).unwrap();
        assert_eq!(fault.event_label(), "无线模组故障");
        assert_eq!(
            fault.summary(),
            "Wi-Fi、桌面蓝牙、PO50B连续 3 次启动失败，设备已断电并停止自动重试"
        );
    }

    #[test]
    fn mcc_alarm_codes_share_existing_status_and_log_payloads() {
        for code in [
            0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503,
        ] {
            let status = [3, 0, 0, 0, 0, 0, 82, code as u8, (code >> 8) as u8, 0];
            assert_eq!(StatusPayload::decode(&status).unwrap().fault_code, code);
            let event = [
                2,
                (code >> 8) as u8,
                code as u8,
                (code >> 8) as u8,
                if (0x010c..=0x010e).contains(&code) {
                    (code - 0x010b) as u8
                } else {
                    0
                },
                0,
                0,
                0,
            ];
            assert_eq!(LogEventPayload::decode(&event).unwrap().code, code);
        }
        // MCC alarms add no opcodes; 0x3A/0x3B belong to Profile 3 record details.
        for opcode in 0x3C..=0x3D {
            assert!(FrameType::try_from(opcode).is_err());
        }
        assert_eq!(
            FrameType::try_from(0x3B).unwrap(),
            FrameType::StoredLogDetail
        );
    }

    #[test]
    fn rejects_live_and_stored_events_without_facade_adapters() {
        let live = [2, 6, 0x99, 0x09, 0, 0, 0, 0];
        let stored = [0, 0, 0, 0, 0, 6, 0x99, 0x09, 0, 0, 0, 0];

        assert_eq!(
            LogEventPayload::decode(&live),
            Err(ProtocolError::InvalidPayload)
        );
        assert_eq!(
            StoredLogPayload::decode(&stored),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn rejects_catalog_events_wrapped_in_the_wrong_module() {
        let live = [2, 6, 0x01, 0x01, 0, 0, 0, 0];
        let stored = [0, 0, 0, 0, 2, 6, 0x01, 0x01, 0, 0, 0, 0];

        assert_eq!(
            LogEventPayload::decode(&live),
            Err(ProtocolError::InvalidPayload)
        );
        assert_eq!(
            StoredLogPayload::decode(&stored),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn realtime_logs_accept_only_firmware_warning_and_error_levels() {
        for (level, expected) in [(1, LogLevel::Warn), (2, LogLevel::Error)] {
            let payload = [level, 5, 0x01, 0x05, 0, 0, 0, 0];
            assert_eq!(LogEventPayload::decode(&payload).unwrap().level, expected);
        }
        for level in [0, 3, 4, 255] {
            let payload = [level, 5, 0x01, 0x05, 0, 0, 0, 0];
            assert_eq!(
                LogEventPayload::decode(&payload),
                Err(ProtocolError::InvalidPayload)
            );
        }
    }

    #[test]
    fn system_hardware_fault_identifies_the_failed_peripheral() {
        let payload = [2, 6, 0x03, 0x06, 0x20, 0x03, 0x05, 0x03];
        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.event_label(), "从控板通信自检故障");
        assert_eq!(
            log.summary(),
            "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接"
        );
    }

    #[test]
    fn system_reset_fault_is_not_misidentified_as_a_peripheral() {
        let payload = [2, 6, 0x03, 0x06, 0x04, 0xE2, 0x11, 0x00];
        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.event_label(), "任务看门狗超时");
        assert_eq!(
            log.summary(),
            "系统因任务看门狗超时复位，超时任务：按压控制、从控通信"
        );
    }

    #[test]
    fn all_new_active_alarms_have_status_and_log_adapters() {
        for code in [0x0110u16, 0x0306, 0x0405, 0x0605] {
            let status = [3, 0, 0, 0, 0, 0, 80, code as u8, (code >> 8) as u8, 0];
            assert_eq!(StatusPayload::decode(&status).unwrap().fault_code, code);
            let log = [
                2,
                (code >> 8) as u8,
                code as u8,
                (code >> 8) as u8,
                0,
                0,
                0,
                0,
            ];
            assert!(LogEventPayload::decode(&log).is_ok());
        }
    }
}
