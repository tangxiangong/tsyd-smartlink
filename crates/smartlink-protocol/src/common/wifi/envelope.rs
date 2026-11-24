//! 编码和解码 Wi-Fi TCP 的 TSL1 封装，并在遇到无效帧后重新同步。

use crate::common::device::{self, DeviceFrame, ProtocolError};

pub const WIFI_ENVELOPE_PREFIX: &[u8; 4] = b"TSL1";
const MAX_FRAME_LEN: usize = device::MAX_FRAME_LEN;
const MAX_TEXT_LEN: usize = WIFI_ENVELOPE_PREFIX.len() + 2 + MAX_FRAME_LEN * 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WifiEnvelopeError {
    InvalidHex,
    InvalidLength,
    Protocol(ProtocolError),
}

impl From<ProtocolError> for WifiEnvelopeError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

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

    pub fn push_bytes(&mut self, bytes: &[u8]) -> Vec<Result<DeviceFrame, WifiEnvelopeError>> {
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
                    frames.push(Err(WifiEnvelopeError::InvalidLength));
                    continue;
                }
                Err(error) => {
                    self.buf.drain(..1);
                    frames.push(Err(error));
                    continue;
                }
            };

            let needed = WIFI_ENVELOPE_PREFIX.len() + 2 + frame_len * 2;
            if self.buf.len() < needed {
                break;
            }

            let raw = match decode_hex_frame(&self.buf[..needed], frame_len) {
                Ok(raw) => raw,
                Err(error) => {
                    self.buf.drain(..1);
                    frames.push(Err(error));
                    continue;
                }
            };

            self.buf.drain(..needed);
            frames.push(device::decode_frame(&raw).map_err(WifiEnvelopeError::from));
        }

        if self.buf.len() > MAX_TEXT_LEN {
            self.keep_possible_prefix_tail();
        }

        frames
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

fn envelope_len(header: &[u8]) -> Result<usize, WifiEnvelopeError> {
    Ok(((hex_value(header[4])? << 4) | hex_value(header[5])?) as usize)
}

fn decode_hex_frame(envelope: &[u8], frame_len: usize) -> Result<Vec<u8>, WifiEnvelopeError> {
    let mut raw = Vec::with_capacity(frame_len);
    for idx in 0..frame_len {
        let offset = WIFI_ENVELOPE_PREFIX.len() + 2 + idx * 2;
        raw.push((hex_value(envelope[offset])? << 4) | hex_value(envelope[offset + 1])?);
    }
    Ok(raw)
}

fn hex_digit(nibble: u8) -> u8 {
    match nibble & 0x0F {
        0..=9 => b'0' + (nibble & 0x0F),
        value => b'A' + (value - 10),
    }
}

fn hex_value(byte: u8) -> Result<u8, WifiEnvelopeError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(WifiEnvelopeError::InvalidHex),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{FrameType, ProductFrame};

    #[test]
    fn encodes_frame_for_wifi_tcp() {
        let frame =
            ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap();
        let encoded = encode_wifi_envelope(&frame.encode());

        assert_eq!(&encoded[..6], b"TSL10C");
    }

    #[test]
    fn parser_decodes_split_envelope() {
        let mut parser = WifiEnvelopeParser::new();
        let envelope = encode_wifi_envelope(
            &ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap()
                .encode(),
        );

        assert!(parser.push_bytes(&envelope[..10]).is_empty());
        let frames = parser.push_bytes(&envelope[10..]);

        assert_eq!(frames.len(), 1);
        let cpr = ProductFrame::try_from(frames[0].as_ref().unwrap()).unwrap();
        assert_eq!(cpr.frame_type(), FrameType::Hello);
    }

    #[test]
    fn parser_resyncs_after_leading_noise() {
        let mut parser = WifiEnvelopeParser::new();
        let mut bytes = b"noise".to_vec();
        bytes.extend_from_slice(&encode_wifi_envelope(
            &ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap()
                .encode(),
        ));
        let frames = parser.push_bytes(&bytes);

        assert_eq!(frames.len(), 1);
        assert!(frames[0].is_ok());
    }

    #[test]
    fn parser_skips_oversized_length_and_resyncs() {
        let mut parser = WifiEnvelopeParser::new();
        let mut bytes = b"TSL1FF".to_vec();
        bytes.extend_from_slice(&encode_wifi_envelope(
            &ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap()
                .encode(),
        ));
        let frames = parser.push_bytes(&bytes);

        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0], Err(WifiEnvelopeError::InvalidLength));
        assert!(frames[1].is_ok());
    }

    #[test]
    fn parser_reports_invalid_hex() {
        let mut parser = WifiEnvelopeParser::new();

        let frames = parser.push_bytes(b"TSL10CAA560100010001000000000Z");

        assert_eq!(frames, vec![Err(WifiEnvelopeError::InvalidHex)]);
    }

    #[test]
    fn parser_recovers_after_invalid_hex() {
        let mut parser = WifiEnvelopeParser::new();
        let valid = encode_wifi_envelope(
            &ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap()
                .encode(),
        );
        let mut invalid = valid.clone();
        *invalid.last_mut().unwrap() = b'Z';

        assert_eq!(
            parser.push_bytes(&invalid),
            vec![Err(WifiEnvelopeError::InvalidHex)]
        );
        let frames = parser.push_bytes(&valid);

        assert_eq!(frames.len(), 1);
        assert!(frames[0].is_ok());
    }

    #[test]
    fn parser_continues_after_invalid_envelope_in_same_tcp_chunk() {
        let mut parser = WifiEnvelopeParser::new();
        let valid = encode_wifi_envelope(
            &ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 0, &[])
                .unwrap()
                .encode(),
        );
        let mut bytes = valid.clone();
        *bytes.last_mut().unwrap() = b'Z';
        bytes.extend_from_slice(&valid);

        let frames = parser.push_bytes(&bytes);

        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0], Err(WifiEnvelopeError::InvalidHex));
        assert!(frames[1].is_ok());
    }

    #[test]
    fn parser_preserves_unknown_profile_for_device_router() {
        let mut parser = WifiEnvelopeParser::new();
        let frame = DeviceFrame::new(0x3456, 0xA7, 9, &[1, 2, 3]).unwrap();

        let frames = parser.push_bytes(&encode_wifi_envelope(&frame.encode()));

        assert_eq!(frames, vec![Ok(frame)]);
    }
}
