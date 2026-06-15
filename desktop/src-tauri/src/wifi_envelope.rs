use crate::ble_protocol::{BleFrame, ProtocolError, decode_frame};

pub const WIFI_ENVELOPE_PREFIX: &[u8; 4] = b"MCC1";
const MAX_FRAME_LEN: usize = crate::ble_protocol::MAX_FRAME_LEN;
const MAX_TEXT_LEN: usize = WIFI_ENVELOPE_PREFIX.len() + 2 + MAX_FRAME_LEN * 2;

pub fn encode_wifi_envelope(frame: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(WIFI_ENVELOPE_PREFIX.len() + 2 + frame.len() * 2);
    out.extend_from_slice(WIFI_ENVELOPE_PREFIX);
    out.push(hex_digit((frame.len() >> 4) as u8));
    out.push(hex_digit(frame.len() as u8));

    for byte in frame {
        out.push(hex_digit(byte >> 4));
        out.push(hex_digit(*byte));
    }

    out
}

pub struct WifiEnvelopeParser {
    buf: Vec<u8>,
}

impl WifiEnvelopeParser {
    pub fn new() -> Self {
        Self {
            buf: Vec::with_capacity(MAX_TEXT_LEN),
        }
    }

    pub fn push_bytes(&mut self, bytes: &[u8]) -> Result<Vec<BleFrame>, ProtocolError> {
        self.buf.extend_from_slice(bytes);

        let mut frames = Vec::new();
        loop {
            self.resync();
            if self.buf.len() < WIFI_ENVELOPE_PREFIX.len() + 2 {
                break;
            }

            let frame_len = match envelope_len(&self.buf[..WIFI_ENVELOPE_PREFIX.len() + 2]) {
                Ok(frame_len) if (1..=MAX_FRAME_LEN).contains(&frame_len) => frame_len,
                Ok(_) => {
                    self.buf.drain(..1);
                    continue;
                }
                Err(error) => {
                    self.buf.drain(..1);
                    return Err(error);
                }
            };

            let needed = WIFI_ENVELOPE_PREFIX.len() + 2 + frame_len * 2;
            if self.buf.len() < needed {
                break;
            }

            let mut raw = Vec::with_capacity(frame_len);
            for idx in 0..frame_len {
                let offset = WIFI_ENVELOPE_PREFIX.len() + 2 + idx * 2;
                let high = match hex_value(self.buf[offset]) {
                    Ok(value) => value,
                    Err(error) => {
                        self.buf.drain(..1);
                        return Err(error);
                    }
                };
                let low = match hex_value(self.buf[offset + 1]) {
                    Ok(value) => value,
                    Err(error) => {
                        self.buf.drain(..1);
                        return Err(error);
                    }
                };
                raw.push((high << 4) | low);
            }

            self.buf.drain(..needed);
            frames.push(decode_frame(&raw)?);
        }

        if self.buf.len() > MAX_TEXT_LEN {
            self.keep_possible_prefix_tail();
        }

        Ok(frames)
    }

    fn resync(&mut self) {
        while self.buf.len() >= WIFI_ENVELOPE_PREFIX.len()
            && &self.buf[..WIFI_ENVELOPE_PREFIX.len()] != WIFI_ENVELOPE_PREFIX
        {
            self.buf.drain(..1);
        }
    }

    fn keep_possible_prefix_tail(&mut self) {
        let keep_from = self
            .buf
            .iter()
            .rposition(|byte| *byte == WIFI_ENVELOPE_PREFIX[0])
            .unwrap_or(self.buf.len());
        self.buf.drain(..keep_from);
    }
}

impl Default for WifiEnvelopeParser {
    fn default() -> Self {
        Self::new()
    }
}

fn envelope_len(header: &[u8]) -> Result<usize, ProtocolError> {
    Ok(((hex_value(header[4])? << 4) | hex_value(header[5])?) as usize)
}

fn hex_digit(nibble: u8) -> u8 {
    match nibble & 0x0F {
        0..=9 => b'0' + (nibble & 0x0F),
        value => b'A' + (value - 10),
    }
}

fn hex_value(byte: u8) -> Result<u8, ProtocolError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(ProtocolError::InvalidPayload),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ble_protocol::{BleFrame, FrameType};

    #[test]
    fn encodes_frame_for_wifi_tcp() {
        let frame = BleFrame::new(FrameType::Hello, 0, &[]).unwrap();

        assert_eq!(
            encode_wifi_envelope(&frame.encode()),
            b"MCC108AA56010100005018"
        );
    }

    #[test]
    fn parser_decodes_split_envelope() {
        let mut parser = WifiEnvelopeParser::new();

        assert!(parser.push_bytes(b"MCC108AA56").unwrap().is_empty());
        let frames = parser.push_bytes(b"010100005018").unwrap();

        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].frame_type(), FrameType::Hello);
    }

    #[test]
    fn parser_resyncs_after_leading_noise() {
        let mut parser = WifiEnvelopeParser::new();
        let frames = parser.push_bytes(b"noiseMCC108AA56010100005018").unwrap();

        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].frame_type(), FrameType::Hello);
    }

    #[test]
    fn parser_skips_oversized_length_and_resyncs() {
        let mut parser = WifiEnvelopeParser::new();
        let frames = parser.push_bytes(b"MCC1FFMCC108AA56010100005018").unwrap();

        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].frame_type(), FrameType::Hello);
    }

    #[test]
    fn parser_reports_invalid_hex() {
        let mut parser = WifiEnvelopeParser::new();

        assert_eq!(
            parser.push_bytes(b"MCC108AA5601010000340Z").unwrap_err(),
            ProtocolError::InvalidPayload
        );
    }

    #[test]
    fn parser_recovers_after_invalid_hex() {
        let mut parser = WifiEnvelopeParser::new();

        assert_eq!(
            parser.push_bytes(b"MCC108AA5601010000501Z").unwrap_err(),
            ProtocolError::InvalidPayload
        );
        let frames = parser.push_bytes(b"MCC108AA56010100005018").unwrap();

        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].frame_type(), FrameType::Hello);
    }
}
