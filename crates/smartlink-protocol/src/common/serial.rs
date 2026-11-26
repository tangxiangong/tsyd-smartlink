//! TSH1 v1 串口历史记录帧和泵设备原始记录的编解码。
use crate::{
    common::device::crc16_modbus,
    common::{INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, StoredLogPayload},
    devices::{infusion, injection},
};
pub const MAX_PAYLOAD: usize = 96;
pub fn encode(profile: u16, seq: u16, op: u8, payload: &[u8]) -> Result<Vec<u8>, String> {
    if payload.len() > MAX_PAYLOAD {
        return Err("串口数据长度无效".into());
    }
    let mut bytes = b"TSH1".to_vec();
    bytes.extend_from_slice(&profile.to_le_bytes());
    bytes.extend_from_slice(&seq.to_le_bytes());
    bytes.extend_from_slice(&[op, payload.len() as u8]);
    bytes.extend_from_slice(payload);
    bytes.extend_from_slice(&crc16_modbus(&bytes).to_le_bytes());
    Ok(bytes)
}
#[derive(Debug, PartialEq)]
pub struct Frame {
    pub profile: u16,
    pub seq: u16,
    pub op: u8,
    pub payload: Vec<u8>,
}
#[derive(Default)]
pub struct Decoder {
    bytes: Vec<u8>,
}
impl Decoder {
    pub fn push(&mut self, byte: u8) -> Option<Frame> {
        self.bytes.push(byte);
        loop {
            if self.bytes.len() < 4 {
                return None;
            }
            if &self.bytes[..4] != b"TSH1" {
                self.bytes.remove(0);
                continue;
            }
            if self.bytes.len() < 10 {
                return None;
            }
            let len = usize::from(self.bytes[9]);
            if len > MAX_PAYLOAD {
                self.bytes.remove(0);
                continue;
            }
            let end = 12 + len;
            if self.bytes.len() < end {
                return None;
            }
            if crc16_modbus(&self.bytes[..end - 2])
                != u16::from_le_bytes([self.bytes[end - 2], self.bytes[end - 1]])
            {
                self.bytes.remove(0);
                continue;
            }
            let f = Frame {
                profile: u16::from_le_bytes([self.bytes[4], self.bytes[5]]),
                seq: u16::from_le_bytes([self.bytes[6], self.bytes[7]]),
                op: self.bytes[8],
                payload: self.bytes[10..end - 2].to_vec(),
            };
            self.bytes.drain(..end);
            return Some(f);
        }
    }
}
pub fn decode_record(profile: u16, date: u32, raw: &[u8]) -> Result<StoredLogPayload, String> {
    match profile {
        INFUSION_PROFILE_ID => infusion::serial::decode(date, raw),
        INJECTION_PROFILE_ID => injection::serial::decode(raw),
        _ => Err(super::ProtocolError::BadProfile),
    }
    .map_err(|_| "设备原始历史记录损坏或格式不支持".to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn heartbeat_matches_firmware_golden_vector() {
        assert_eq!(
            encode(2, 7, 2, &[]).unwrap(),
            [0x54, 0x53, 0x48, 0x31, 2, 0, 7, 0, 2, 0, 0xfe, 0xc3]
        );
    }
    #[test]
    fn resynchronizes_after_noise_crc_failure_and_split_frames() {
        let frame = encode(3, 7, 0x82, &[0]).unwrap();
        let mut broken = frame.clone();
        broken[10] = 9;
        let mut decoder = Decoder::default();
        let mut found = Vec::new();
        for b in b"debug text"
            .iter()
            .chain(&broken)
            .chain(&frame)
            .chain(&frame)
        {
            if let Some(f) = decoder.push(*b) {
                found.push(f);
            }
        }
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].seq, 7);
    }
    #[test]
    fn raw_injection_preserves_unknown_time_and_maps_channel_event() {
        let mut raw = [0u8; 50];
        raw[2] = 6;
        raw[49] = 2;
        raw[8] = 255;
        let log = decode_record(3, 0, &raw).unwrap();
        assert_eq!(log.code, 0x307);
        assert_eq!(log.timestamp_sec, u32::MAX);
        assert_eq!(log.injection.unwrap().brand(), "");
        raw[49] = 4;
        assert!(decode_record(3, 0, &raw).is_err());
    }
    #[test]
    fn raw_injection_keeps_detail_page_fields() {
        let mut raw = [0u8; 50];
        raw[2] = 2;
        raw[3] = 5;
        raw[4] = 1;
        raw[5..11].copy_from_slice(&[26, 9, 25, 10, 30, 0]);
        raw[11..16].copy_from_slice(&[0xC6, 0xBD, 0xB0, 0xB2, b'X']);
        raw[25] = 6;
        for (offset, value) in [(26, 1234_u32), (30, 5000), (34, 120), (38, 99)] {
            raw[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        raw[42..50].copy_from_slice(&[12, 0xAA, 0xAA, 12, 1, 6, 0xAA, 0]);
        let log = decode_record(3, 0, &raw).unwrap();
        assert_eq!(log.date_yyyymmdd, Some(20260925));
        assert_eq!(log.timestamp_sec, 10 * 3600 + 30 * 60);
        let detail = log.injection.unwrap();
        assert_eq!(
            (detail.rate, detail.vtbd, detail.total, detail.dose),
            (1234, 5000, 120, 99)
        );
        assert_eq!(
            (detail.syringe_size, detail.pressure_level, detail.dose_unit),
            (6, 6, 12)
        );
        assert_eq!((detail.stage, detail.stage_count), (1, 12));
        assert_eq!(detail.brand(), "平安X");
        assert_eq!(
            log.summary_for_profile(3),
            "开始输液；手动；编程模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；\
             压力等级 80 kPa；注射器 平安X 50 mL；阶段 2/12"
        );
        raw[11..13].copy_from_slice(&[0x81, 0x20]);
        assert_eq!(
            decode_record(3, 0, &raw)
                .unwrap()
                .injection
                .unwrap()
                .brand(),
            ""
        );
    }
    #[test]
    fn raw_infusion_checks_storage_crc_and_date() {
        let mut raw = [0u8; 32];
        raw[..3].copy_from_slice(&[0x4c, 0x49, 1]);
        raw[12] = 1;
        raw[14..16].copy_from_slice(&0x0102u16.to_le_bytes());
        raw[20] = 1;
        let crc = infusion::serial::crc_ccitt(&raw[..30]);
        raw[30..].copy_from_slice(&crc.to_le_bytes());
        assert!(decode_record(2, 0, &raw).is_ok());
        assert!(decode_record(2, 20260924, &raw).is_err());
        raw[18] ^= 1;
        assert!(decode_record(2, 0, &raw).is_err());
    }
}
