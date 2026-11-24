//! 解析日志日期目录、Flash 分区占用及分模块记录统计。

use crate::common::{CPR_PROFILE_ID, INFUSION_PROFILE_ID, ProtocolError, read_u16_le, read_u32_le};

const LOG_DAY_PAYLOAD_LEN: usize = 11;
const LOG_DAY_TOTAL_DAYS_OFFSET: usize = 0;
const LOG_DAY_VALID_OFFSET: usize = 2;
const LOG_DAY_DATE_OFFSET: usize = 3;
const LOG_DAY_RECORD_COUNT_OFFSET: usize = 7;

/// 规范日志模块目录的条目数，与固件 `LOG_LFS_MODULE_COUNT` 一致。
use crate::devices::{cpr::LOG_MODULE_COUNT, infusion};
const LOG_STORAGE_PAYLOAD_LEN: usize = 13;
const LOG_STORAGE_FLAGS_OFFSET: usize = 0;
const LOG_STORAGE_CAPACITY_OFFSET: usize = 1;
const LOG_STORAGE_TOTAL_RECORDS_OFFSET: usize = 5;
const LOG_STORAGE_SLOT_SIZE_OFFSET: usize = 9;
const LOG_STORAGE_TOTAL_DAYS_OFFSET: usize = 11;
const LOG_STORAGE_FLAG_ONLINE: u8 = 1 << 0;
const LOG_STORAGE_FLAG_MOUNTED: u8 = 1 << 1;
const LOG_STORAGE_FLAG_WRITE_ERROR: u8 = 1 << 2;
const LOG_MODULE_USAGE_PAYLOAD_LEN: usize = LOG_MODULE_COUNT * 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogDayPayload {
    pub total_days: u16,
    pub valid: bool,
    pub date_yyyymmdd: u32,
    pub record_count: u32,
}

impl LogDayPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != LOG_DAY_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        let valid = match payload[LOG_DAY_VALID_OFFSET] {
            0 => false,
            1 => true,
            _ => return Err(ProtocolError::InvalidPayload),
        };
        Ok(Self {
            total_days: read_u16_le(payload, LOG_DAY_TOTAL_DAYS_OFFSET),
            valid,
            date_yyyymmdd: read_u32_le(payload, LOG_DAY_DATE_OFFSET),
            record_count: read_u32_le(payload, LOG_DAY_RECORD_COUNT_OFFSET),
        })
    }
}

/// W25Q128 日志分区的整体占用。设备只上报原始条数与容量，字节换算留给客户端。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogStoragePayload {
    pub online: bool,
    pub mounted: bool,
    pub had_write_error: bool,
    pub capacity_bytes: u32,
    pub total_records: u32,
    pub record_slot_size: u16,
    pub total_days: u16,
}

impl LogStoragePayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != LOG_STORAGE_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }
        let flags = payload[LOG_STORAGE_FLAGS_OFFSET];
        Ok(Self {
            online: flags & LOG_STORAGE_FLAG_ONLINE != 0,
            mounted: flags & LOG_STORAGE_FLAG_MOUNTED != 0,
            had_write_error: flags & LOG_STORAGE_FLAG_WRITE_ERROR != 0,
            capacity_bytes: read_u32_le(payload, LOG_STORAGE_CAPACITY_OFFSET),
            total_records: read_u32_le(payload, LOG_STORAGE_TOTAL_RECORDS_OFFSET),
            record_slot_size: read_u16_le(payload, LOG_STORAGE_SLOT_SIZE_OFFSET),
            total_days: read_u16_le(payload, LOG_STORAGE_TOTAL_DAYS_OFFSET),
        })
    }
}

/// 按日志模块分类的记录条数，下标 `i` 对应 `module_id = i + 1`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogModuleUsagePayload {
    pub module_records: Vec<u32>,
}

impl LogModuleUsagePayload {
    pub fn decode_for_profile(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        let expected_len = match profile_id {
            INFUSION_PROFILE_ID => infusion::LOG_MODULE_COUNT * 4,
            CPR_PROFILE_ID => LOG_MODULE_USAGE_PAYLOAD_LEN,
            _ => return Err(ProtocolError::BadProfile),
        };
        if payload.len() != expected_len {
            return Err(ProtocolError::InvalidPayload);
        }
        let module_records = payload
            .as_chunks::<4>()
            .0
            .iter()
            .map(|record| read_u32_le(record, 0))
            .collect();
        Ok(Self { module_records })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{FrameType, MAX_PAYLOAD_LEN};

    #[test]
    fn decodes_log_day_payload() {
        let mut payload = [3, 0, 1, 0, 0, 0, 0, 42, 0, 0, 0];
        payload[3..7].copy_from_slice(&20260707u32.to_le_bytes());
        let day = LogDayPayload::decode(&payload).unwrap();

        assert_eq!(
            day,
            LogDayPayload {
                total_days: 3,
                valid: true,
                date_yyyymmdd: 20260707,
                record_count: 42,
            }
        );
    }

    #[test]
    fn decodes_log_storage_payload() {
        let mut payload = [0u8; LOG_STORAGE_PAYLOAD_LEN];
        payload[0] = LOG_STORAGE_FLAG_ONLINE | LOG_STORAGE_FLAG_MOUNTED;
        payload[1..5].copy_from_slice(&(16u32 * 1024 * 1024).to_le_bytes());
        payload[5..9].copy_from_slice(&1234u32.to_le_bytes());
        payload[9..11].copy_from_slice(&56u16.to_le_bytes());
        payload[11..13].copy_from_slice(&7u16.to_le_bytes());

        let storage = LogStoragePayload::decode(&payload).unwrap();

        assert_eq!(
            storage,
            LogStoragePayload {
                online: true,
                mounted: true,
                had_write_error: false,
                capacity_bytes: 16 * 1024 * 1024,
                total_records: 1234,
                record_slot_size: 56,
                total_days: 7,
            }
        );
        assert!(LogStoragePayload::decode(&payload[..12]).is_err());
        assert!(LogStoragePayload::decode(&[payload.as_slice(), &[0]].concat()).is_err());
    }

    #[test]
    fn decodes_log_module_usage_payload() {
        let mut payload = [0u8; LOG_MODULE_USAGE_PAYLOAD_LEN];
        for (index, records) in [700u32, 0, 34, 0, 0, 500, 0].into_iter().enumerate() {
            payload[index * 4..index * 4 + 4].copy_from_slice(&records.to_le_bytes());
        }

        let usage =
            LogModuleUsagePayload::decode_for_profile(crate::common::CPR_PROFILE_ID, &payload)
                .unwrap();

        assert_eq!(usage.module_records, vec![700, 0, 34, 0, 0, 500, 0]);
        assert!(
            LogModuleUsagePayload::decode_for_profile(
                crate::common::CPR_PROFILE_ID,
                &payload[..24]
            )
            .is_err()
        );

        let infusion = &payload[..8];
        assert_eq!(
            LogModuleUsagePayload::decode_for_profile(INFUSION_PROFILE_ID, infusion)
                .unwrap()
                .module_records,
            vec![700, 0]
        );
        assert!(LogModuleUsagePayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_err());
        for unsupported in [crate::common::INJECTION_PROFILE_ID, 0xffff] {
            assert_eq!(
                LogModuleUsagePayload::decode_for_profile(unsupported, &payload),
                Err(ProtocolError::BadProfile)
            );
        }
    }

    #[test]
    fn log_storage_frames_stay_inside_the_generic_payload_limit() {
        // 两个应答分成两帧，正是因为通用帧只有 32 字节 Payload。
        const {
            assert!(LOG_STORAGE_PAYLOAD_LEN <= MAX_PAYLOAD_LEN);
            assert!(LOG_MODULE_USAGE_PAYLOAD_LEN <= MAX_PAYLOAD_LEN);
            assert!(LOG_STORAGE_PAYLOAD_LEN + LOG_MODULE_USAGE_PAYLOAD_LEN > MAX_PAYLOAD_LEN);
        }
        assert_eq!(FrameType::try_from(0x37).unwrap(), FrameType::LogStorage);
        assert_eq!(
            FrameType::try_from(0x39).unwrap(),
            FrameType::LogModuleUsage
        );
    }
}
