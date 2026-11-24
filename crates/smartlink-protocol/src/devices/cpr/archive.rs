use super::{SUPPORTED_LOG_EVENT_CODES, alarms::mcc_history_details_valid};
use crate::common::{ProtocolError, StoredLogPayload, read_u16_le};

pub(crate) fn decode(payload: &[u8]) -> Result<StoredLogPayload, ProtocolError> {
    if payload.len() != 31 {
        return Err(ProtocolError::InvalidPayload);
    }
    let mut log = StoredLogPayload::from_header(payload, 11)?;
    if !(1..=7).contains(&log.module)
        || !SUPPORTED_LOG_EVENT_CODES.contains(&log.code)
        || log.code == 0x0104
        || payload[10] > 20
    {
        return Err(ProtocolError::InvalidPayload);
    }
    log.flags = read_u16_le(payload, 8);
    log.data_len = payload[10];
    log.data.copy_from_slice(&payload[11..31]);
    if !mcc_history_details_valid(log.code, log.flags, &log.data[..usize::from(log.data_len)]) {
        return Err(ProtocolError::InvalidPayload);
    }
    Ok(log)
}
