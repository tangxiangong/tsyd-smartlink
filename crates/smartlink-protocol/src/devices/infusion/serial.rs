//! 输液泵原始 Flash 记录校验和历史格式转换。
use crate::common::{ProtocolError, StoredLogPayload, read_u32_le};
pub(crate) fn crc_ccitt(bytes: &[u8]) -> u16 {
    let mut crc = 0xffffu16;
    for &byte in bytes {
        crc ^= u16::from(byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
        }
    }
    crc
}
pub(crate) fn decode(date: u32, raw: &[u8]) -> Result<StoredLogPayload, ProtocolError> {
    if raw.len() != 32 {
        return Err(ProtocolError::InvalidPayload);
    }
    let mut payload = [0u8; super::archive::PAYLOAD_LEN];
    if raw[..3] != [0x4c, 0x49, 1]
        || read_u32_le(raw, 4) != date
        || read_u32_le(raw, 20) == 0
        || crc_ccitt(&raw[..30]) != u16::from_le_bytes([raw[30], raw[31]])
    {
        return Err(ProtocolError::InvalidPayload);
    }
    payload[..4].copy_from_slice(&raw[8..12]);
    payload[4] = raw[3];
    payload[5] = raw[12];
    payload[6..12].copy_from_slice(&raw[14..20]);
    super::archive::decode(&payload)
}
