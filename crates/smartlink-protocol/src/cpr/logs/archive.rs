//! 解析各产品历史日志的日期、级别及事件，并生成对应产品的摘要。

use super::events::SUPPORTED_LOG_EVENT_CODES;
use super::injection::{INJECTION_STORED_LOG_PAYLOAD_LEN, InjectionLogDetail};
use crate::cpr::alarms::{
    log_event_label, log_module_label, mcc_history_details_valid, mcc_history_summary,
};
use crate::cpr::{
    CPR_PROFILE_ID, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, ProtocolError, read_u16_le,
    read_u32_le,
};

const STORED_LOG_PAYLOAD_LEN: usize = 12;

const INJECTION_MODE_NAMES: [&str; 8] = [
    "速度模式",
    "微量模式",
    "时间模式",
    "药物模式",
    "体重模式",
    "编程模式",
    "间断给药",
    "新生儿模式",
];

const STORED_LOG_TIMESTAMP_OFFSET: usize = 0;
const STORED_LOG_LEVEL_OFFSET: usize = 4;
const STORED_LOG_MODULE_OFFSET: usize = 5;
const STORED_LOG_CODE_OFFSET: usize = 6;
const STORED_LOG_ARG0_OFFSET: usize = 8;
const STORED_LOG_ARG1_OFFSET: usize = 10;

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

impl StoredLogPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_for_profile(CPR_PROFILE_ID, payload)
    }

    pub fn decode_for_profile(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        let expected_len = if profile_id == INJECTION_PROFILE_ID {
            INJECTION_STORED_LOG_PAYLOAD_LEN
        } else if profile_id == CPR_PROFILE_ID {
            31
        } else {
            STORED_LOG_PAYLOAD_LEN
        };
        if payload.len() != expected_len {
            return Err(ProtocolError::InvalidPayload);
        }
        let module = payload[STORED_LOG_MODULE_OFFSET];
        let code = read_u16_le(payload, STORED_LOG_CODE_OFFSET);
        let supported = if profile_id == INJECTION_PROFILE_ID {
            (1..=4).contains(&module)
                && (1..=16).contains(&(code & 255))
                && read_u16_le(payload, 8) <= 2
                && read_u16_le(payload, 10) <= 7
                && (read_u32_le(payload, 0) < 86400 || read_u32_le(payload, 0) == u32::MAX)
        } else if profile_id == INFUSION_PROFILE_ID {
            matches!(code, 0x0101..=0x0102 | 0x0105..=0x0107 | 0x0109..=0x010A | 0x0201..=0x0214)
                && matches!(module, 1 | 2)
        } else {
            (1..=7).contains(&module) && SUPPORTED_LOG_EVENT_CODES.contains(&code)
        };
        if module != (code >> 8) as u8 || !supported {
            return Err(ProtocolError::InvalidPayload);
        }

        let mut data = [0u8; 20];
        let (flags, data_len) = if profile_id == CPR_PROFILE_ID {
            if payload[10] > 20 || code == 0x0104 {
                return Err(ProtocolError::InvalidPayload);
            }
            data.copy_from_slice(&payload[11..31]);
            let flags = read_u16_le(payload, 8);
            if !mcc_history_details_valid(code, flags, &data[..usize::from(payload[10])]) {
                return Err(ProtocolError::InvalidPayload);
            }
            (flags, payload[10])
        } else {
            (0, 0)
        };
        Ok(Self {
            flags,
            data_len,
            data,
            date_yyyymmdd: (profile_id == INJECTION_PROFILE_ID).then(|| read_u32_le(payload, 12)),
            timestamp_sec: read_u32_le(payload, STORED_LOG_TIMESTAMP_OFFSET),
            level: StoredLogLevel::try_from(payload[STORED_LOG_LEVEL_OFFSET])?,
            module,
            code,
            arg0: read_u16_le(
                payload,
                if profile_id == CPR_PROFILE_ID {
                    11
                } else {
                    STORED_LOG_ARG0_OFFSET
                },
            ),
            arg1: read_u16_le(
                payload,
                if profile_id == CPR_PROFILE_ID {
                    13
                } else {
                    STORED_LOG_ARG1_OFFSET
                },
            ),
            injection: None,
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code, self.arg0, self.arg1)
    }

    pub fn summary(&self) -> String {
        mcc_history_summary(
            self.code,
            self.flags,
            &self.data[..usize::from(self.data_len)],
        )
    }

    pub fn module_label_for_profile(&self, profile_id: u16) -> &'static str {
        if profile_id == INJECTION_PROFILE_ID {
            ["通道 A", "通道 B", "通道 C", "系统"]
                .get(usize::from(self.module.saturating_sub(1)))
                .copied()
                .unwrap_or("--")
        } else if profile_id == INFUSION_PROFILE_ID {
            match self.module {
                1 => "输液操作",
                2 => "输液报警",
                _ => "输液泵",
            }
        } else {
            self.module_label()
        }
    }

    pub fn event_label_for_profile(&self, profile_id: u16) -> &'static str {
        if profile_id == INJECTION_PROFILE_ID {
            [
                "开机",
                "关机",
                "开始输液",
                "输液暂停",
                "修改输液参数",
                "电池电量偏低",
                "电池耗尽",
                "恢复出厂设置",
                "快排开始",
                "快排停止",
                "手动bolus开始",
                "手动bolus停止",
                "阶段更新",
                "自动bolus开始",
                "自动bolus停止",
                "输液完成",
            ]
            .get(usize::from((self.code & 255).saturating_sub(1)))
            .copied()
            .unwrap_or("--")
        } else if profile_id == INFUSION_PROFILE_ID {
            infusion_log_event_label(self.code)
        } else {
            self.event_label()
        }
    }

    pub fn summary_for_profile(&self, profile_id: u16) -> String {
        if profile_id == INJECTION_PROFILE_ID {
            // Same wording as the clients' `injectionLogSummary`, so keyword
            // filtering matches what the user sees.
            let trigger = ["自动", "手动", "报警"]
                .get(usize::from(self.arg0))
                .copied()
                .unwrap_or("未知原因");
            let mode = INJECTION_MODE_NAMES
                .get(usize::from(self.arg1))
                .copied()
                .unwrap_or("未知模式");
            let mut summary = format!(
                "{}；{}；{}",
                self.event_label_for_profile(profile_id),
                trigger,
                mode
            );
            if let Some(detail) = &self.injection {
                summary.push('；');
                summary.push_str(&detail.summary(self.arg1));
            }
            summary
        } else if profile_id == INFUSION_PROFILE_ID {
            infusion_log_event_summary(self.code, self.arg0, self.arg1)
        } else {
            self.summary()
        }
    }
}

fn infusion_log_event_label(code: u16) -> &'static str {
    match code {
        0x0101 => "开机",
        0x0102 => "关机",
        0x0103 => "开始冲洗",
        0x0104 => "冲洗完成",
        0x0105 => "开始输注",
        0x0106 => "停止输注",
        0x0107 => "开始预充",
        0x0108 => "停止预充",
        0x0109 => "开始 Bolus",
        0x010A => "停止 Bolus",
        0x010B => "静音",
        0x010C => "修改速度",
        0x010D => "开始反抽",
        0x010E => "停止反抽",
        0x0201 => "下气泡报警",
        0x0202 => "泵门开启",
        0x0203 => "下游阻塞",
        0x0204 => "上游阻塞",
        0x0205 => "输液完成",
        0x0206 => "输液速度异常",
        0x0207 => "电池电量耗尽",
        0x0208 => "主从通信异常",
        0x0209 => "上气泡传感器故障",
        0x020A => "上压力传感器故障",
        0x020B => "温度过高",
        0x020C => "系统故障",
        0x020D => "泵故障",
        0x020E => "上气泡报警",
        0x020F => "下气泡传感器故障",
        0x0210 => "下压力传感器故障",
        0x0211 => "电池电量低",
        0x0212 => "加热器故障",
        0x0213 => "交流电源断开",
        0x0214 => "长时间未操作",
        _ => "输液泵日志",
    }
}

fn infusion_log_event_summary(code: u16, arg0: u16, arg1: u16) -> String {
    let event = infusion_log_event_label(code);
    if matches!(code, 0x0201..=0x0214) {
        return format!("设备报警：{event}");
    }
    let decimal_ml = |value: u16| format!("{}.{:01} mL", value / 10, value % 10);
    match code {
        0x0103 => format!("开始冲洗：速度 {}/h", decimal_ml(arg0)),
        0x0104 => format!("冲洗完成：冲洗量 {}", decimal_ml(arg0)),
        0x0105 => {
            let mode = match arg0 {
                0 => Some("滴数模式"),
                1 => Some("容量模式"),
                2 => Some("体重模式"),
                3 => Some("药物模式"),
                4 => Some("编程模式"),
                5 => Some("时间容量模式"),
                6 => Some("新生儿模式"),
                7 => Some("微量模式"),
                _ => None,
            };
            mode.map_or_else(
                || "开始输注".to_string(),
                |mode| format!("开始输注：{mode}"),
            )
        }
        0x0106 => format!("停止输注：累计输注 {}", decimal_ml(arg0)),
        0x0107 => format!("开始预充：速度 {}/h", decimal_ml(arg0)),
        0x0109 if arg1 > 0 => format!(
            "开始 Bolus：速度 {}/h，单次剂量 {} mL",
            decimal_ml(arg0),
            arg1
        ),
        0x0109 => format!("开始 Bolus：速度 {}/h", decimal_ml(arg0)),
        0x010C => format!("修改速度：{}/h", decimal_ml(arg0)),
        0x010D => format!("开始反抽：速度 {}/h", decimal_ml(arg0)),
        0x010E => format!("停止反抽：反抽量 {}", decimal_ml(arg0)),
        _ => format!("输液泵操作：{event}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cpr::{
        CprFrame, CprFrameStreamDecoder, FrameType, alarms::active_alarm_name, decode_frame,
    };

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
        let log = StoredLogPayload::decode(&payload).unwrap();
        assert_eq!(log.summary(), "按压启动 连续按压 110 3.5 500");
        payload[6] = 7;
        assert_eq!(
            StoredLogPayload::decode(&payload).unwrap().summary(),
            "按压停止 连续按压 110 3.5 500 00:05:39"
        );
        payload[6] = 1;
        payload[21] = 12;
        assert_eq!(
            StoredLogPayload::decode(&payload).unwrap().summary(),
            "电机失联 00:05:39"
        );
        payload[10] = 11;
        assert!(StoredLogPayload::decode(&payload).is_err());
        assert!(StoredLogPayload::decode(&payload[..12]).is_err());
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
                    StoredLogPayload::decode(&payload).is_err(),
                    "{code:x} len={len}"
                );
            }
        }
        let mut start = [0u8; 31];
        start[5..11].copy_from_slice(&[1, 5, 1, 0, 0, 12]);
        assert!(
            StoredLogPayload::decode(&start).is_err(),
            "start requires a run snapshot flag"
        );
    }

    #[test]
    fn decodes_stored_log_payload_with_info_level() {
        let mut payload = [0u8; 31];
        payload[..8].copy_from_slice(&[0x80, 0x4F, 0x78, 0x6A, 0, 6, 0x02, 0x06]);
        let log = StoredLogPayload::decode(&payload).unwrap();

        assert_eq!(log.level, StoredLogLevel::Info);
        assert_eq!(log.code, 0x0602);
    }

    #[test]
    fn profile_two_power_on_golden_record_is_valid() {
        let payload = [0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0];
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
        assert_eq!(
            action.summary_for_profile(INFUSION_PROFILE_ID),
            "开始输注：滴数模式"
        );

        let mut finish = [0u8; STORED_LOG_PAYLOAD_LEN];
        finish[STORED_LOG_MODULE_OFFSET] = 1;
        finish[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0106u16.to_le_bytes());
        finish[STORED_LOG_ARG0_OFFSET..STORED_LOG_ARG0_OFFSET + 2]
            .copy_from_slice(&123u16.to_le_bytes());
        let finish = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &finish).unwrap();
        assert_eq!(
            finish.summary_for_profile(INFUSION_PROFILE_ID),
            "停止输注：累计输注 12.3 mL"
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
            "设备报警：下压力传感器故障"
        );
    }

    #[test]
    fn profile_two_log_codes_do_not_change_profile_one_semantics() {
        let mut payload = [0u8; STORED_LOG_PAYLOAD_LEN];
        payload[STORED_LOG_MODULE_OFFSET] = 2;
        payload[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0214u16.to_le_bytes());
        assert_eq!(
            StoredLogPayload::decode(&payload),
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
            let record = StoredLogPayload::decode(&history(0x060b, &[id])).unwrap();
            assert_eq!(record.summary(), active_alarm_name(id));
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
            assert!(StoredLogPayload::decode(&history(0x060b, &data)).is_err());
        }
        for (code, data) in [(0x0708, vec![1, 1]), (0x0709, vec![]), (0x070a, vec![])] {
            assert!(
                StoredLogPayload::decode(&history(code, &data))
                    .unwrap()
                    .summary()
                    .contains("手柄")
            );
        }
    }

    #[test]
    fn co2_history_preserves_connection_state_and_error_precedence() {
        assert!(
            StoredLogPayload::decode(&history(0x0403, &[1, 1, 0, 0]))
                .unwrap()
                .summary()
                .contains("已连接")
        );
        assert!(
            StoredLogPayload::decode(&history(0x0403, &[0, 0, 0, 0]))
                .unwrap()
                .summary()
                .contains("尚未确认")
        );
        assert!(
            !StoredLogPayload::decode(&history(0x0403, &[0, 0, 1, 0]))
                .unwrap()
                .summary()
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
        let encoded = CprFrame::new(FrameType::StoredLog, 9, &payload)
            .unwrap()
            .encode();
        assert_eq!(encoded.len(), 43);
        let mut decoder = CprFrameStreamDecoder::default();
        assert!(decoder.push(&encoded[..31]).is_empty());
        assert_eq!(decoder.push(&encoded[31..]), vec![decode_frame(&encoded)]);
        let log = StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.data_len, 20);
        assert_eq!(log.data[19], 0x7f);
        assert!(log.summary().contains("气道阀"));
        payload[11] = 1;
        assert!(StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).is_err());
    }
}
