//! 各设备共享的历史记录字段及基于 profile 的解码分派。
//!

use crate::{
    common::{
        CPR_PROFILE_ID, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, ProtocolError, read_u16_le,
        read_u32_le,
    },
    devices::{
        cpr, infusion,
        injection::{self, InjectionLogDetail},
    },
};
const STORED_LOG_TIMESTAMP_OFFSET: usize = 0;
const STORED_LOG_LEVEL_OFFSET: usize = 4;
const STORED_LOG_MODULE_OFFSET: usize = 5;
const STORED_LOG_CODE_OFFSET: usize = 6;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoredLogLevel {
    Info,
    Warn,
    Error,
    Debug,
}

impl TryFrom<u8> for StoredLogLevel {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, ProtocolError> {
        match value {
            0 => Ok(Self::Info),
            1 => Ok(Self::Warn),
            2 => Ok(Self::Error),
            3 => Ok(Self::Debug),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }
}

impl StoredLogLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
            Self::Debug => "DEBUG",
        }
    }
}

/// 按物理记录从新到旧读取，设备时间调整后仍与泵屏幕的顺序一致。
pub fn stored_log_index(record_count: u32, offset: u32) -> u32 {
    record_count - 1 - offset
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredLogPayload {
    pub flags: u16,
    pub data_len: u8,
    pub data: [u8; 20],
    /// 注射泵记录自带日期，其余产品的日期由日目录提供。
    pub date_yyyymmdd: Option<u32>,
    pub timestamp_sec: u32,
    pub level: StoredLogLevel,
    pub module: u8,
    pub code: u16,
    pub arg0: u16,
    pub arg1: u16,
    /// 仅注射泵使用，在收到 STORED_LOG_DETAIL 应答后填入。
    pub injection: Option<InjectionLogDetail>,
}

/// 是否允许在该设备的历史查询中使用指定事件。
pub fn supports_history_event(profile_id: u16, code: u16) -> bool {
    match profile_id {
        CPR_PROFILE_ID => cpr::SUPPORTED_LOG_EVENT_CODES.contains(&code),
        INFUSION_PROFILE_ID => infusion::archive::supports_event(code),
        INJECTION_PROFILE_ID => injection::archive::supports_event(code),
        _ => false,
    }
}
/// 该设备的历史模块编号是否有效。
pub fn supports_history_module(profile_id: u16, module: u8) -> bool {
    match profile_id {
        CPR_PROFILE_ID => (1..=cpr::LOG_MODULE_COUNT).contains(&usize::from(module)),
        INFUSION_PROFILE_ID => infusion::archive::supports_module(module),
        INJECTION_PROFILE_ID => injection::archive::supports_module(module),
        _ => false,
    }
}

impl StoredLogPayload {
    pub fn decode_for_profile(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        match profile_id {
            CPR_PROFILE_ID => cpr::archive::decode(payload),
            INFUSION_PROFILE_ID => infusion::archive::decode(payload),
            INJECTION_PROFILE_ID => injection::archive::decode(payload),
            _ => Err(ProtocolError::BadProfile),
        }
    }

    pub(crate) fn from_header(payload: &[u8], arg_offset: usize) -> Result<Self, ProtocolError> {
        let module = payload[STORED_LOG_MODULE_OFFSET];
        let code = read_u16_le(payload, STORED_LOG_CODE_OFFSET);
        if module != (code >> 8) as u8 {
            return Err(ProtocolError::InvalidPayload);
        }
        Ok(Self {
            timestamp_sec: read_u32_le(payload, STORED_LOG_TIMESTAMP_OFFSET),
            level: StoredLogLevel::try_from(payload[STORED_LOG_LEVEL_OFFSET])?,
            module,
            code,
            arg0: read_u16_le(payload, arg_offset),
            arg1: read_u16_le(payload, arg_offset + 2),
            flags: 0,
            data_len: 0,
            data: [0; 20],
            date_yyyymmdd: None,
            injection: None,
        })
    }
    pub fn module_label_for_profile(&self, profile_id: u16) -> &'static str {
        match profile_id {
            INJECTION_PROFILE_ID => injection::archive::module_label(self.module),
            INFUSION_PROFILE_ID => infusion::archive::module_label(self.module),
            CPR_PROFILE_ID => cpr::alarms::log_module_label(self.module),
            _ => "--",
        }
    }
    pub fn event_label_for_profile(&self, profile_id: u16) -> &'static str {
        match profile_id {
            INJECTION_PROFILE_ID => injection::archive::event_label(self.code),
            INFUSION_PROFILE_ID => infusion::archive::event_label(self.code),
            CPR_PROFILE_ID if self.code == 0x0105 && self.flags & 0x8000 != 0 => "按压启动",
            CPR_PROFILE_ID => cpr::alarms::log_event_label(self.code, self.arg0, self.arg1),
            _ => "--",
        }
    }
    pub fn summary_for_profile(&self, profile_id: u16) -> String {
        match profile_id {
            INJECTION_PROFILE_ID => injection::archive::summary(self),
            INFUSION_PROFILE_ID => infusion::archive::summary(self.code, self.arg0, self.arg1),
            CPR_PROFILE_ID => cpr::alarms::mcc_history_summary(
                self.code,
                self.flags,
                &self.data[..usize::from(self.data_len)],
            ),
            _ => "--".to_string(),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::devices::infusion::archive::PAYLOAD_LEN as STORED_LOG_PAYLOAD_LEN;
    use crate::devices::injection::archive::PAYLOAD_LEN as INJECTION_STORED_LOG_PAYLOAD_LEN;
    use crate::{
        common::{FrameType, ProductFrame, ProductFrameStreamDecoder, decode_frame},
        devices::cpr::alarms::active_alarm_name,
    };
    const STORED_LOG_ARG0_OFFSET: usize = 8;

    #[test]
    fn injection_pages_match_screen_order_even_across_rtc_rollback() {
        let dates = [20260912, 20260910, 20260912, 0];
        let indices: Vec<_> = (0..4).map(|offset| stored_log_index(4, offset)).collect();
        assert_eq!(indices, [3, 2, 1, 0]);
        assert_eq!(
            indices
                .iter()
                .map(|&i| dates[i as usize])
                .collect::<Vec<_>>(),
            [0, 20260912, 20260910, 20260912]
        );
        assert_eq!(stored_log_index(40000, 39999), 0);
        assert_eq!(stored_log_index(4, 0), 3);
    }

    #[test]
    fn injection_history_has_a_separate_catalog() {
        let mut payload = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        payload[..16].copy_from_slice(&[192, 168, 0, 0, 0, 3, 3, 3, 1, 0, 4, 0, 47, 40, 53, 1]);
        let log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.timestamp_sec, 43200);
        assert_eq!(log.date_yyyymmdd, Some(20260911));
        for len in [12, 16] {
            assert!(
                StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload[..len])
                    .is_err()
            );
        }
        assert!(StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_err());
        assert_eq!(log.module_label_for_profile(INJECTION_PROFILE_ID), "通道 C");
        assert_eq!(
            log.event_label_for_profile(INJECTION_PROFILE_ID),
            "开始输液"
        );
        for (offset, value) in [(5, 5), (6, 17), (8, 3), (10, 8)] {
            let mut invalid = payload;
            invalid[offset] = value;
            assert!(StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &invalid).is_err());
        }
    }

    #[test]
    fn injection_history_accepts_unknown_time_but_rejects_other_out_of_range_times() {
        let mut payload = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        payload[..16].copy_from_slice(&[255, 255, 255, 255, 0, 3, 3, 3, 1, 0, 4, 0, 0, 0, 0, 0]);
        let log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.timestamp_sec, u32::MAX);
        assert_eq!(log.date_yyyymmdd, Some(0));
        assert_eq!(
            log.event_label_for_profile(INJECTION_PROFILE_ID),
            "开始输液"
        );
        for time in [0_u32, 86399, 86400, u32::MAX - 1] {
            payload[..4].copy_from_slice(&time.to_le_bytes());
            assert_eq!(
                StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).is_ok(),
                time < 86400
            );
        }
    }

    #[test]
    fn mcc_history_preserves_start_stop_and_fault_snapshots() {
        let mut payload = [0u8; 31];
        payload[5] = 1;
        payload[6] = 5;
        payload[7] = 1;
        payload[9] = 0x80;
        payload[10] = 12;
        payload[11..23].copy_from_slice(&[4, 35, 110, 0, 244, 1, 83, 1, 0, 0, 0, 0]);
        let log =
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload).unwrap();
        assert_eq!(
            log.summary_for_profile(CPR_PROFILE_ID),
            "按压启动 连续按压 110 3.5 500"
        );
        payload[6] = 7;
        assert_eq!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload)
                .unwrap()
                .summary_for_profile(CPR_PROFILE_ID),
            "按压停止 连续按压 110 3.5 500 00:05:39"
        );
        payload[6] = 1;
        payload[21] = 12;
        assert_eq!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload)
                .unwrap()
                .summary_for_profile(CPR_PROFILE_ID),
            "电机失联 00:05:39"
        );
        payload[10] = 11;
        assert!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload).is_err()
        );
        assert!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload[..12])
                .is_err()
        );
    }

    /// 验证同一事件的超时和无效回包各自保留固件记录的原因与数值。
    #[test]
    fn stored_motor_warnings_distinguish_timeout_and_invalid_frame() {
        for (length, timeout, expected) in [
            (0, 100, "发出指令后 100 ms 内未收到电机应答"),
            (7, 0, "电机回包无法解析，收到 7 字节"),
        ] {
            let mut payload = [0; 31];
            payload[4..19]
                .copy_from_slice(&[1, 1, 10, 1, 0, 0, 8, 3, 0, 0, 0, length, 0, timeout, 0]);
            let log = StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).unwrap();
            assert_eq!(log.event_label_for_profile(CPR_PROFILE_ID), "电机通信");
            assert_eq!(log.summary_for_profile(CPR_PROFILE_ID), expected);
        }
    }

    #[test]
    fn mcc_history_rejects_missing_typed_details() {
        for (code, length) in [
            (0x0105u16, 12),
            (0x0103, 8),
            (0x0203, 10),
            (0x0301, 8),
            (0x0303, 8),
            (0x0501, 10),
            (0x0606, 8),
            (0x060a, 4),
            (0x0703, 6),
            (0x0704, 1),
            (0x0705, 1),
            (0x0609, 1),
        ] {
            for len in 0..length {
                let mut payload = [0u8; 31];
                payload[5] = (code >> 8) as u8;
                payload[6..8].copy_from_slice(&code.to_le_bytes());
                payload[10] = len;
                assert!(
                    StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload)
                        .is_err(),
                    "{code:x} len={len}"
                );
            }
        }
        let mut start = [0u8; 31];
        start[5..11].copy_from_slice(&[1, 5, 1, 0, 0, 12]);
        assert!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &start).is_err(),
            "start requires a run snapshot flag"
        );
    }

    #[test]
    fn decodes_stored_log_payload_with_info_level() {
        let mut payload = [0u8; 31];
        payload[..8].copy_from_slice(&[0x80, 0x4F, 0x78, 0x6A, 0, 6, 0x02, 0x06]);
        let log =
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload).unwrap();

        assert_eq!(log.level, StoredLogLevel::Info);
        assert_eq!(log.code, 0x0602);
    }

    #[test]
    fn profile_two_power_on_golden_record_is_valid() {
        let payload = [0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0];
        assert_eq!(
            StoredLogPayload::decode_for_profile(0xffff, &payload),
            Err(ProtocolError::BadProfile)
        );
        let log = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.code, 0x0101);
        assert_eq!(log.event_label_for_profile(INFUSION_PROFILE_ID), "开机");
    }

    #[test]
    fn profile_two_stored_actions_and_alarms_use_infusion_catalog() {
        let mut action = [0u8; STORED_LOG_PAYLOAD_LEN];
        action[STORED_LOG_MODULE_OFFSET] = 1;
        action[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0105u16.to_le_bytes());
        let action = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &action).unwrap();
        assert_eq!(
            action.module_label_for_profile(INFUSION_PROFILE_ID),
            "输液操作"
        );
        assert_eq!(
            action.event_label_for_profile(INFUSION_PROFILE_ID),
            "开始输注"
        );
        assert_eq!(action.summary_for_profile(INFUSION_PROFILE_ID), "滴数模式");

        let mut finish = [0u8; STORED_LOG_PAYLOAD_LEN];
        finish[STORED_LOG_MODULE_OFFSET] = 1;
        finish[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0106u16.to_le_bytes());
        finish[STORED_LOG_ARG0_OFFSET..STORED_LOG_ARG0_OFFSET + 2]
            .copy_from_slice(&123u16.to_le_bytes());
        let finish = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &finish).unwrap();
        assert_eq!(
            finish.summary_for_profile(INFUSION_PROFILE_ID),
            "累计输注 12.3 mL"
        );

        let mut alarm = [0u8; STORED_LOG_PAYLOAD_LEN];
        alarm[STORED_LOG_LEVEL_OFFSET] = 2;
        alarm[STORED_LOG_MODULE_OFFSET] = 2;
        alarm[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0210u16.to_le_bytes());
        let alarm = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &alarm).unwrap();
        assert_eq!(
            alarm.event_label_for_profile(INFUSION_PROFILE_ID),
            "下压力传感器故障"
        );
        assert_eq!(
            alarm.summary_for_profile(INFUSION_PROFILE_ID),
            "下游压力采样或标定状态异常"
        );
    }

    #[test]
    fn profile_two_log_codes_do_not_change_profile_one_semantics() {
        let mut payload = [0u8; STORED_LOG_PAYLOAD_LEN];
        payload[STORED_LOG_MODULE_OFFSET] = 2;
        payload[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0214u16.to_le_bytes());
        assert_eq!(
            StoredLogPayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload),
            Err(ProtocolError::InvalidPayload)
        );
        assert!(StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_ok());

        payload[STORED_LOG_MODULE_OFFSET] = 1;
        payload[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0103u16.to_le_bytes());
        assert_eq!(
            StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload),
            Err(ProtocolError::InvalidPayload)
        );
    }

    fn history(code: u16, data: &[u8]) -> [u8; 31] {
        let mut p = [0u8; 31];
        p[4] = 1;
        p[5] = (code >> 8) as u8;
        p[6] = code as u8;
        p[7] = (code >> 8) as u8;
        p[10] = data.len() as u8;
        p[11..11 + data.len()].copy_from_slice(data);
        p
    }

    #[test]
    fn alarm_history_validates_the_episode_and_names_every_alarm() {
        for id in 4..=12 {
            let record = StoredLogPayload::decode_for_profile(
                crate::common::CPR_PROFILE_ID,
                &history(0x060b, &[id]),
            )
            .unwrap();
            assert_eq!(
                record.summary_for_profile(CPR_PROFILE_ID),
                active_alarm_name(id)
            );
        }
        for data in [
            vec![],
            vec![0],
            vec![13],
            vec![1],
            vec![2],
            vec![3],
            vec![1, 2],
        ] {
            assert!(
                StoredLogPayload::decode_for_profile(
                    crate::common::CPR_PROFILE_ID,
                    &history(0x060b, &data)
                )
                .is_err()
            );
        }
        for (code, data) in [(0x0708, vec![1, 1]), (0x0709, vec![]), (0x070a, vec![])] {
            assert!(
                StoredLogPayload::decode_for_profile(
                    crate::common::CPR_PROFILE_ID,
                    &history(code, &data)
                )
                .unwrap()
                .summary_for_profile(CPR_PROFILE_ID)
                .contains("手柄")
            );
        }
    }

    #[test]
    fn co2_history_preserves_connection_state_and_error_precedence() {
        assert!(
            StoredLogPayload::decode_for_profile(
                crate::common::CPR_PROFILE_ID,
                &history(0x0403, &[1, 1, 0, 0])
            )
            .unwrap()
            .summary_for_profile(CPR_PROFILE_ID)
            .contains("已连接")
        );
        assert!(
            StoredLogPayload::decode_for_profile(
                crate::common::CPR_PROFILE_ID,
                &history(0x0403, &[0, 0, 0, 0])
            )
            .unwrap()
            .summary_for_profile(CPR_PROFILE_ID)
            .contains("尚未确认")
        );
        assert!(
            !StoredLogPayload::decode_for_profile(
                crate::common::CPR_PROFILE_ID,
                &history(0x0403, &[0, 0, 1, 0])
            )
            .unwrap()
            .summary_for_profile(CPR_PROFILE_ID)
            .contains("尚未确认")
        );
    }

    #[test]
    fn airway_fault_history_accepts_the_complete_firmware_snapshot() {
        let mut payload = [0u8; 31];
        payload[4] = 2;
        payload[5] = 6;
        payload[6] = 0x0a;
        payload[7] = 6;
        payload[10] = 20;
        payload[11] = 6;
        payload[12] = 10;
        payload[30] = 0x7f;
        let encoded = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::StoredLog,
            9,
            &payload,
        )
        .unwrap()
        .encode();
        assert_eq!(encoded.len(), 43);
        let mut decoder = ProductFrameStreamDecoder::default();
        assert!(decoder.push(&encoded[..31]).is_empty());
        assert_eq!(decoder.push(&encoded[31..]), vec![decode_frame(&encoded)]);
        let log = StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.data_len, 20);
        assert_eq!(log.data[19], 0x7f);
        assert!(log.summary_for_profile(CPR_PROFILE_ID).contains("气道阀"));
        payload[11] = 1;
        assert!(StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).is_err());
    }
}
