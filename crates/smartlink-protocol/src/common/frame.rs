//! 在通用设备帧之上校验设备类别和操作码，处理拆包，并清除敏感载荷的临时缓冲。

use super::{CPR_PROFILE_ID, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, MAX_PAYLOAD_LEN};

use crate::common::device::{self, DeviceFrame, DeviceFrameStreamDecoder};
use zeroize::Zeroize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameType {
    Hello = 0x01,
    HelloAck = 0x02,
    GetStatus = 0x03,
    Status = 0x04,
    StartStream = 0x05,
    Ack = 0x06,
    Nack = 0x07,
    StopStream = 0x08,
    AuthRequest = 0x09,
    AuthResult = 0x0A,
    WifiScanRequest = 0x0B,
    WifiScanResult = 0x0C,
    WifiProvisionBegin = 0x0D,
    WifiProvisionChunk = 0x0E,
    WifiProvisionCommit = 0x0F,
    WifiProvisionResult = 0x10,
    SetupAuthBegin = 0x11,
    SetupAuthChallenge = 0x12,
    SetupAuthProof = 0x13,
    SetupAuthResult = 0x14,
    WifiProvisionAck = 0x15,
    WifiOnboardingCancel = 0x16,
    SessionClosing = 0x17,
    StreamSample = 0x20,
    Targets = 0x21,
    GetBattery = 0x22,
    Battery = 0x23,
    GetUsageTime = 0x24,
    UsageTime = 0x25,
    LogEvent = 0x30,
    LogAck = 0x31,
    LogDayRequest = 0x32,
    LogDay = 0x33,
    StoredLogRequest = 0x34,
    StoredLog = 0x35,
    LogStorageRequest = 0x36,
    LogStorage = 0x37,
    LogModuleUsageRequest = 0x38,
    LogModuleUsage = 0x39,
    StoredLogDetailRequest = 0x3A,
    StoredLogDetail = 0x3B,
    /// 打开新快照或恢复设备保留的历史导出快照。
    HistoryExportOpen = 0x40,
    /// 确认快照标识和允许的单批记录数。
    HistoryExportOpened = 0x41,
    /// 按倒序读取快照中的连续日志。
    HistoryExportRead = 0x42,
    /// 携带连续记录字节流的一段。
    HistoryExportData = 0x43,
    /// 确认批次完整性或返回读取错误。
    HistoryExportEnd = 0x44,
    /// 补充当前批次的数据帧发送额度。
    HistoryExportCredit = 0x45,
    /// 释放当前连接的批量传输，保留设备快照。
    HistoryExportClose = 0x46,
    /// 读取设备快照内固定的日期目录。
    HistoryExportDay = 0x47,
    Error = 0x7F,
}

impl TryFrom<u8> for FrameType {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, ProtocolError> {
        match value {
            0x01 => Ok(Self::Hello),
            0x02 => Ok(Self::HelloAck),
            0x03 => Ok(Self::GetStatus),
            0x04 => Ok(Self::Status),
            0x05 => Ok(Self::StartStream),
            0x06 => Ok(Self::Ack),
            0x07 => Ok(Self::Nack),
            0x08 => Ok(Self::StopStream),
            0x09 => Ok(Self::AuthRequest),
            0x0A => Ok(Self::AuthResult),
            0x0B => Ok(Self::WifiScanRequest),
            0x0C => Ok(Self::WifiScanResult),
            0x0D => Ok(Self::WifiProvisionBegin),
            0x0E => Ok(Self::WifiProvisionChunk),
            0x0F => Ok(Self::WifiProvisionCommit),
            0x10 => Ok(Self::WifiProvisionResult),
            0x11 => Ok(Self::SetupAuthBegin),
            0x12 => Ok(Self::SetupAuthChallenge),
            0x13 => Ok(Self::SetupAuthProof),
            0x14 => Ok(Self::SetupAuthResult),
            0x15 => Ok(Self::WifiProvisionAck),
            0x16 => Ok(Self::WifiOnboardingCancel),
            0x17 => Ok(Self::SessionClosing),
            0x20 => Ok(Self::StreamSample),
            0x21 => Ok(Self::Targets),
            0x22 => Ok(Self::GetBattery),
            0x23 => Ok(Self::Battery),
            0x24 => Ok(Self::GetUsageTime),
            0x25 => Ok(Self::UsageTime),
            0x30 => Ok(Self::LogEvent),
            0x31 => Ok(Self::LogAck),
            0x32 => Ok(Self::LogDayRequest),
            0x33 => Ok(Self::LogDay),
            0x34 => Ok(Self::StoredLogRequest),
            0x35 => Ok(Self::StoredLog),
            0x36 => Ok(Self::LogStorageRequest),
            0x37 => Ok(Self::LogStorage),
            0x38 => Ok(Self::LogModuleUsageRequest),
            0x39 => Ok(Self::LogModuleUsage),
            0x3A => Ok(Self::StoredLogDetailRequest),
            0x3B => Ok(Self::StoredLogDetail),
            0x40 => Ok(Self::HistoryExportOpen),
            0x41 => Ok(Self::HistoryExportOpened),
            0x42 => Ok(Self::HistoryExportRead),
            0x43 => Ok(Self::HistoryExportData),
            0x44 => Ok(Self::HistoryExportEnd),
            0x45 => Ok(Self::HistoryExportCredit),
            0x46 => Ok(Self::HistoryExportClose),
            0x47 => Ok(Self::HistoryExportDay),
            0x7F => Ok(Self::Error),
            _ => Err(ProtocolError::UnknownFrameType),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtocolError {
    PayloadTooLong,
    FrameTooShort,
    BadMagic,
    BadVersion,
    BadLength,
    BadCrc,
    BadProfile,
    UnknownFrameType,
    InvalidPayload,
}

impl From<device::ProtocolError> for ProtocolError {
    fn from(error: device::ProtocolError) -> Self {
        match error {
            device::ProtocolError::PayloadTooLong => Self::PayloadTooLong,
            device::ProtocolError::FrameTooShort => Self::FrameTooShort,
            device::ProtocolError::BadMagic => Self::BadMagic,
            device::ProtocolError::BadVersion => Self::BadVersion,
            device::ProtocolError::BadLength => Self::BadLength,
            device::ProtocolError::BadCrc => Self::BadCrc,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProductFrame {
    profile_id: u16,
    frame_type: FrameType,
    seq: u8,
    payload: Vec<u8>,
}

impl ProductFrame {
    pub fn new_for_profile(
        profile_id: u16,
        frame_type: FrameType,
        seq: u8,
        payload: &[u8],
    ) -> Result<Self, ProtocolError> {
        if !matches!(
            profile_id,
            CPR_PROFILE_ID | INFUSION_PROFILE_ID | INJECTION_PROFILE_ID
        ) {
            return Err(ProtocolError::BadProfile);
        }
        if payload.len() > MAX_PAYLOAD_LEN {
            return Err(ProtocolError::PayloadTooLong);
        }

        Ok(Self {
            profile_id,
            frame_type,
            seq,
            payload: payload.to_vec(),
        })
    }

    pub fn frame_type(&self) -> FrameType {
        self.frame_type
    }

    pub fn profile_id(&self) -> u16 {
        self.profile_id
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
        let mut frame = self.to_device_frame();
        let encoded = frame.encode();
        frame.zeroize_payload();
        encoded
    }

    pub fn to_device_frame(&self) -> DeviceFrame {
        DeviceFrame::new(
            self.profile_id,
            self.frame_type as u8,
            self.seq,
            &self.payload,
        )
        .expect("ProductFrame payload was validated at construction")
    }
}

impl TryFrom<&DeviceFrame> for ProductFrame {
    type Error = ProtocolError;

    fn try_from(frame: &DeviceFrame) -> Result<Self, Self::Error> {
        if !matches!(
            frame.profile_id(),
            CPR_PROFILE_ID | INFUSION_PROFILE_ID | INJECTION_PROFILE_ID
        ) {
            return Err(ProtocolError::BadProfile);
        }
        Ok(Self {
            profile_id: frame.profile_id(),
            frame_type: FrameType::try_from(frame.opcode())?,
            seq: frame.seq(),
            payload: frame.payload().to_vec(),
        })
    }
}

pub fn decode_frame(frame: &[u8]) -> Result<ProductFrame, ProtocolError> {
    let generic = device::decode_frame(frame)?;
    ProductFrame::try_from(&generic)
}

#[derive(Debug, Default)]
pub struct ProductFrameStreamDecoder {
    generic: DeviceFrameStreamDecoder,
}

impl ProductFrameStreamDecoder {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<ProductFrame, ProtocolError>> {
        self.generic
            .push(chunk)
            .into_iter()
            .map(|result| {
                let generic = result.map_err(ProtocolError::from)?;
                ProductFrame::try_from(&generic)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{MAGIC, MIN_FRAME_LEN, crc16_modbus};
    use crate::devices::cpr::telemetry::STATUS_PAYLOAD_LEN;

    #[test]
    fn injection_profile_round_trips_three_channel_sample() {
        let mut payload = [0u8; 32];
        payload[..4].copy_from_slice(&[1, 0, 2, 7]);
        let frame = ProductFrame::new_for_profile(
            INJECTION_PROFILE_ID,
            FrameType::StreamSample,
            9,
            &payload,
        )
        .unwrap();
        assert_eq!(decode_frame(&frame.encode()).unwrap(), frame);
    }

    #[test]
    fn hello_frame_is_valid_and_short() {
        let frame =
            ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 7, &[])
                .unwrap();
        let encoded = frame.encode();
        assert_eq!(&encoded[..2], &MAGIC);
        assert_eq!(encoded.len(), MIN_FRAME_LEN);
        assert_eq!(decode_frame(&encoded).unwrap(), frame);
    }

    #[test]
    fn frame_accessors_expose_validated_contents() {
        let payload = [0x10, 0x20, 0x30];
        let frame = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::Ack,
            9,
            &payload,
        )
        .unwrap();

        assert_eq!(frame.frame_type(), FrameType::Ack);
        assert_eq!(frame.seq(), 9);
        assert_eq!(frame.payload(), &payload);
    }

    #[test]
    fn crc16_modbus_matches_standard_golden_vector() {
        assert_eq!(crc16_modbus(b"123456789"), 0x4B37);
    }

    #[test]
    fn hello_frame_matches_expected_wire_bytes() {
        let frame =
            ProductFrame::new_for_profile(crate::common::CPR_PROFILE_ID, FrameType::Hello, 7, &[])
                .unwrap();
        let encoded = frame.encode();

        assert_eq!(
            &encoded[..10],
            &[0xAA, 0x56, 0x01, 0x00, 0x01, 0x00, 0x01, 0x07, 0, 0]
        );
        assert_eq!(decode_frame(&encoded).unwrap(), frame);
    }

    #[test]
    fn auth_request_round_trips_six_digit_pairing_pin() {
        let frame = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::AuthRequest,
            8,
            b"123456",
        )
        .unwrap();
        let encoded = frame.encode();

        assert_eq!(decode_frame(&encoded).unwrap(), frame);
        assert_eq!(frame.payload(), b"123456");
    }

    #[test]
    fn rejects_payload_longer_than_transport_maximum() {
        let err = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::StreamSample,
            1,
            &[0; MAX_PAYLOAD_LEN + 1],
        )
        .unwrap_err();
        assert_eq!(err, ProtocolError::PayloadTooLong);
    }

    #[test]
    fn detects_crc_mismatch() {
        let frame = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::GetStatus,
            3,
            &[],
        )
        .unwrap();
        let mut encoded = frame.encode();
        let last = encoded.len() - 1;
        encoded[last] ^= 0x80;
        assert_eq!(decode_frame(&encoded).unwrap_err(), ProtocolError::BadCrc);
    }

    #[test]
    fn stream_decoder_reassembles_split_frame() {
        let encoded = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::Status,
            7,
            &[0; STATUS_PAYLOAD_LEN],
        )
        .unwrap()
        .encode();
        let mut decoder = ProductFrameStreamDecoder::default();

        assert!(decoder.push(&encoded[..5]).is_empty());
        assert_eq!(decoder.push(&encoded[5..]), vec![decode_frame(&encoded)]);
    }

    #[test]
    fn stream_decoder_separates_concatenated_frames() {
        let hello_ack = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::HelloAck,
            1,
            &[1, 1, 0, 0, 1],
        )
        .unwrap()
        .encode();
        let status = ProductFrame::new_for_profile(
            crate::common::CPR_PROFILE_ID,
            FrameType::Status,
            2,
            &[0; STATUS_PAYLOAD_LEN],
        )
        .unwrap()
        .encode();
        let mut combined = hello_ack.clone();
        combined.extend_from_slice(&status);
        let mut decoder = ProductFrameStreamDecoder::default();

        assert_eq!(
            decoder.push(&combined),
            vec![decode_frame(&hello_ack), decode_frame(&status)]
        );
    }
}
