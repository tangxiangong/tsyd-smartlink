//! 注射泵原始 Flash 记录和 GBK 品牌文本转换。
use super::InjectionLogDetail;
use crate::common::{ProtocolError, StoredLogPayload, read_u32_le};
pub(crate) fn decode(raw: &[u8]) -> Result<StoredLogPayload, ProtocolError> {
    if raw.len() != 50 {
        return Err(ProtocolError::InvalidPayload);
    }
    let mut payload = [0u8; super::archive::PAYLOAD_LEN];
    if raw[..2] == [255, 255] || raw[2] > 15 || raw[3] > 7 || raw[4] > 2 || raw[49] > 3 {
        return Err(ProtocolError::InvalidPayload);
    }
    let time = if raw[8] > 23 || raw[9] > 59 || raw[10] > 59 {
        u32::MAX
    } else {
        u32::from(raw[8]) * 3600 + u32::from(raw[9]) * 60 + u32::from(raw[10])
    };
    payload[..4].copy_from_slice(&time.to_le_bytes());
    payload[4] = match raw[2] {
        6 => 2,
        5 => 1,
        _ => 0,
    };
    payload[5] = raw[49] + 1;
    payload[6] = raw[2] + 1;
    payload[7] = payload[5];
    payload[8] = raw[4];
    payload[10] = raw[3];
    let year = 2000 + u32::from(raw[5]);
    let valid = raw[5] <= 99
        && chrono::NaiveDate::from_ymd_opt(year as i32, u32::from(raw[6]), u32::from(raw[7]))
            .is_some();
    let date = if valid {
        year * 10000 + u32::from(raw[6]) * 100 + u32::from(raw[7])
    } else {
        0
    };
    payload[12..16].copy_from_slice(&date.to_le_bytes());
    // rate, vtbd, total and dose, in the wireless STORED_LOG order.
    payload[16..].copy_from_slice(&raw[26..42]);
    let mut log = super::archive::decode(&payload)?;
    // drugConc, drugUnit and presLevel1 are never written by the firmware.
    log.injection = Some(InjectionLogDetail::new(
        [26, 30, 34, 38].map(|offset| read_u32_le(raw, offset)),
        [raw[25], raw[47], raw[42], raw[46], raw[45]],
        &gbk_brand(&raw[11..25]),
    ));
    Ok(log)
}
/// Brand bytes up to NUL as GBK. Invalid text is dropped, like the wireless
/// firmware conversion, instead of rejecting the record.
fn gbk_brand(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    encoding_rs::GBK
        .decode_without_bom_handling_and_without_replacement(&bytes[..end])
        .filter(|text| !text.chars().any(char::is_control))
        .map(|text| text.into_owned())
        .unwrap_or_default()
}
