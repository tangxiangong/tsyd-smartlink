//! 通用设备帧、CRC 校验及流式解码，供各产品的传输实现共用。

use serde::Serialize;
use zeroize::Zeroize;

pub const MAGIC: [u8; 2] = [0xAA, 0x56];
pub const VERSION_MAJOR: u8 = 1;
pub const VERSION_MINOR: u8 = 0;
pub const CORE_PROFILE_ID: u16 = 0;
pub const MAX_PAYLOAD_LEN: usize = 32;
pub const MAX_FRAME_LEN: usize = 44;
pub const MIN_FRAME_LEN: usize = 12;

const VERSION_MAJOR_INDEX: usize = 2;
const VERSION_MINOR_INDEX: usize = 3;
const PROFILE_INDEX: usize = 4;
const OPCODE_INDEX: usize = 6;
const SEQ_INDEX: usize = 7;
const PAYLOAD_LEN_INDEX: usize = 8;
const PAYLOAD_INDEX: usize = 10;
const CRC_LEN: usize = 2;

/// Mirrors desktop injectionModel: model, optional H, optional eight ASCII
/// digits, and optional -SETUP. BLE and SoftAP must choose the same profile.
pub fn profile_id_for_device_name(name: &str) -> u16 {
    let normalized = name.trim().to_ascii_uppercase();
    let identity = normalized.strip_suffix("-SETUP").unwrap_or(&normalized);
    let injection = ["TS-1002A", "TS-1002B", "TS-1002C"].iter().any(|prefix| {
        identity.strip_prefix(prefix).is_some_and(|suffix| {
            let suffix = suffix.strip_prefix('H').unwrap_or(suffix);
            suffix.is_empty() || (suffix.len() == 8 && suffix.bytes().all(|b| b.is_ascii_digit()))
        })
    });
    if injection {
        crate::cpr::INJECTION_PROFILE_ID
    } else if identity.starts_with("TS-1003A") || identity.starts_with("TS-1003B") {
        crate::cpr::INFUSION_PROFILE_ID
    } else {
        crate::cpr::CPR_PROFILE_ID
    }
}

/// Formats the same major/minor bytes carried by every frame for user-facing APIs.
pub fn protocol_version_string() -> String {
    format!("{VERSION_MAJOR}.{VERSION_MINOR}")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolError {
    PayloadTooLong,
    FrameTooShort,
    BadMagic,
    BadVersion,
    BadLength,
    BadCrc,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceFrame {
    profile_id: u16,
    opcode: u8,
    seq: u8,
    payload: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFrameEvent {
    pub session_id: String,
    pub profile_id: u16,
    pub opcode: u8,
    pub seq: u8,
    pub payload: Vec<u8>,
}

impl DeviceFrameEvent {
    pub fn new(session_id: impl Into<String>, frame: &DeviceFrame) -> Self {
        Self {
            session_id: session_id.into(),
            profile_id: frame.profile_id(),
            opcode: frame.opcode(),
            seq: frame.seq(),
            payload: frame.payload().to_vec(),
        }
    }
}

impl DeviceFrame {
    pub fn new(
        profile_id: u16,
        opcode: u8,
        seq: u8,
        payload: &[u8],
    ) -> Result<Self, ProtocolError> {
        if payload.len() > MAX_PAYLOAD_LEN {
            return Err(ProtocolError::PayloadTooLong);
        }
        Ok(Self {
            profile_id,
            opcode,
            seq,
            payload: payload.to_vec(),
        })
    }

    pub fn profile_id(&self) -> u16 {
        self.profile_id
    }

    pub fn opcode(&self) -> u8 {
        self.opcode
    }

    pub fn seq(&self) -> u8 {
        self.seq
    }

    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    pub fn zeroize_payload(&mut self) {
        self.payload.zeroize();
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(MIN_FRAME_LEN + self.payload.len());
        out.extend_from_slice(&MAGIC);
        out.push(VERSION_MAJOR);
        out.push(VERSION_MINOR);
        out.extend_from_slice(&self.profile_id.to_le_bytes());
        out.push(self.opcode);
        out.push(self.seq);
        out.extend_from_slice(&(self.payload.len() as u16).to_le_bytes());
        out.extend_from_slice(&self.payload);
        let crc = crc16_modbus(&out[VERSION_MAJOR_INDEX..]);
        out.extend_from_slice(&crc.to_le_bytes());
        out
    }
}

pub fn decode_frame(frame: &[u8]) -> Result<DeviceFrame, ProtocolError> {
    if frame.len() < MIN_FRAME_LEN {
        return Err(ProtocolError::FrameTooShort);
    }
    if frame.len() > MAX_FRAME_LEN {
        return Err(ProtocolError::BadLength);
    }
    if frame[..MAGIC.len()] != MAGIC {
        return Err(ProtocolError::BadMagic);
    }
    if frame[VERSION_MAJOR_INDEX] != VERSION_MAJOR || frame[VERSION_MINOR_INDEX] != VERSION_MINOR {
        return Err(ProtocolError::BadVersion);
    }

    let payload_len = usize::from(u16::from_le_bytes([
        frame[PAYLOAD_LEN_INDEX],
        frame[PAYLOAD_LEN_INDEX + 1],
    ]));
    if payload_len > MAX_PAYLOAD_LEN || frame.len() != MIN_FRAME_LEN + payload_len {
        return Err(ProtocolError::BadLength);
    }

    let expected_crc = u16::from_le_bytes([frame[frame.len() - 2], frame[frame.len() - 1]]);
    let actual_crc = crc16_modbus(&frame[VERSION_MAJOR_INDEX..frame.len() - CRC_LEN]);
    if expected_crc != actual_crc {
        return Err(ProtocolError::BadCrc);
    }

    DeviceFrame::new(
        u16::from_le_bytes([frame[PROFILE_INDEX], frame[PROFILE_INDEX + 1]]),
        frame[OPCODE_INDEX],
        frame[SEQ_INDEX],
        &frame[PAYLOAD_INDEX..PAYLOAD_INDEX + payload_len],
    )
}

#[derive(Debug, Default)]
pub struct DeviceFrameStreamDecoder {
    buffer: Vec<u8>,
}

impl DeviceFrameStreamDecoder {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<DeviceFrame, ProtocolError>> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();

        loop {
            let Some(magic_index) = self
                .buffer
                .windows(MAGIC.len())
                .position(|window| window == MAGIC)
            else {
                let keep_magic_prefix = self.buffer.last() == Some(&MAGIC[0]);
                self.buffer.clear();
                if keep_magic_prefix {
                    self.buffer.push(MAGIC[0]);
                }
                break;
            };

            if magic_index > 0 {
                self.buffer.drain(..magic_index);
            }
            if self.buffer.len() < PAYLOAD_INDEX {
                break;
            }

            let payload_len = usize::from(u16::from_le_bytes([
                self.buffer[PAYLOAD_LEN_INDEX],
                self.buffer[PAYLOAD_LEN_INDEX + 1],
            ]));
            if payload_len > MAX_PAYLOAD_LEN {
                self.buffer.drain(..1);
                frames.push(Err(ProtocolError::BadLength));
                continue;
            }

            let frame_len = MIN_FRAME_LEN + payload_len;
            if self.buffer.len() < frame_len {
                break;
            }

            match decode_frame(&self.buffer[..frame_len]) {
                Ok(frame) => {
                    self.buffer.drain(..frame_len);
                    frames.push(Ok(frame));
                }
                Err(error) => {
                    self.buffer.drain(..1);
                    frames.push(Err(error));
                }
            }
        }

        frames
    }
}

pub fn crc16_modbus(bytes: &[u8]) -> u16 {
    let mut crc = 0xFFFFu16;
    for byte in bytes {
        crc ^= u16::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xA001
            } else {
                crc >> 1
            };
        }
    }
    crc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_version_is_v1_0_without_legacy_v3_compatibility() {
        assert_eq!(protocol_version_string(), "1.0");
        assert_eq!((VERSION_MAJOR, VERSION_MINOR), (1, 0));

        let mut legacy = DeviceFrame::new(1, 1, 1, &[]).unwrap().encode();
        legacy[VERSION_MAJOR_INDEX] = 0x03;
        assert_eq!(decode_frame(&legacy), Err(ProtocolError::BadVersion));
    }

    #[test]
    fn generic_layer_round_trips_unknown_profile_and_opcode() {
        let frame = DeviceFrame::new(0x4321, 0xE7, 9, &[1, 2, 3]).unwrap();
        assert_eq!(decode_frame(&frame.encode()).unwrap(), frame);
    }

    #[test]
    fn variable_payload_accepts_zero_and_current_transport_maximum() {
        for payload in [&[][..], &[0x5A; MAX_PAYLOAD_LEN][..]] {
            let frame = DeviceFrame::new(7, 3, 1, payload).unwrap();
            assert_eq!(decode_frame(&frame.encode()).unwrap().payload(), payload);
        }
    }

    #[test]
    fn previous_28_byte_frames_keep_the_same_wire_length() {
        let payload = [0xA5; 28];
        let encoded = DeviceFrame::new(7, 3, 1, &payload).unwrap().encode();

        assert_eq!(encoded.len(), 40);
        assert_eq!(decode_frame(&encoded).unwrap().payload(), payload);
    }

    #[test]
    fn stream_decoder_reassembles_transport_chunks() {
        let encoded = DeviceFrame::new(7, 3, 1, &[0x5A; MAX_PAYLOAD_LEN])
            .unwrap()
            .encode();
        let mut decoder = DeviceFrameStreamDecoder::default();
        assert!(decoder.push(&encoded[..20]).is_empty());
        assert_eq!(decoder.push(&encoded[20..]), vec![decode_frame(&encoded)]);
    }

    #[test]
    fn crc16_modbus_matches_standard_golden_vector() {
        assert_eq!(crc16_modbus(b"123456789"), 0x4B37);
    }
}

#[cfg(test)]
mod identity_tests {
    #[test]
    fn injection_names_match_frontend_model_boundaries() {
        for base in ["TS-1002A", "TS-1002B", "TS-1002C"] {
            for heated in ["", "H"] {
                for suffix in ["", "12345678"] {
                    for setup in ["", "-SETUP"] {
                        let name = format!("  {base}{heated}{suffix}{setup}  ");
                        assert_eq!(super::profile_id_for_device_name(&name.to_lowercase()), 3);
                    }
                }
            }
        }
        for invalid in [
            "TS-1002CHjunk",
            "TS-1002C123",
            "TS-1002AH123456789",
            "TS-1002D",
        ] {
            assert_eq!(super::profile_id_for_device_name(invalid), 1);
        }
        assert_eq!(super::profile_id_for_device_name("TS-3003E12345678"), 1);
        assert_eq!(
            super::profile_id_for_device_name("TS-1003AH12345678-SETUP"),
            2
        );
    }
}
