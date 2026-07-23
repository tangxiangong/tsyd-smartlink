pub const MAGIC: [u8; 2] = [0xAA, 0x56];
pub const VERSION: u8 = 0x01;
pub const MAX_PAYLOAD_LEN: usize = 12;
pub const MAX_FRAME_LEN: usize = 20;

const MAGIC_LEN: usize = 2;
const VERSION_INDEX: usize = 2;
const FRAME_TYPE_INDEX: usize = 3;
const SEQ_INDEX: usize = 4;
const PAYLOAD_LEN_INDEX: usize = 5;
const PAYLOAD_INDEX: usize = 6;
const CRC_LEN: usize = 2;
const MIN_FRAME_LEN: usize = PAYLOAD_INDEX + CRC_LEN;

const STATUS_PAYLOAD_LEN: usize = 9;
const STATUS_STATE_OFFSET: usize = 0;
const STATUS_MODE_OFFSET: usize = 1;
const STATUS_RUNTIME_SECONDS_OFFSET: usize = 2;
const STATUS_BATTERY_PERCENT_OFFSET: usize = 6;
const STATUS_FAULT_CODE_OFFSET: usize = 7;
const BATTERY_PERCENT_UNKNOWN: u8 = 255;
const BATTERY_PERCENT_MAX: u8 = 100;

const STREAM_SAMPLE_PAYLOAD_LEN: usize = 10;
const STREAM_DEPTH_OFFSET: usize = 0;
const STREAM_RATE_OFFSET: usize = 2;
const STREAM_TIDAL_VOLUME_OFFSET: usize = 4;
const STREAM_ETCO2_OFFSET: usize = 6;
const STREAM_FLAGS_OFFSET: usize = 8;
const OPTIONAL_U16_INVALID: u16 = 0xFFFF;
const STREAM_DEPTH_VALID_BIT: u8 = 0;
const STREAM_RATE_VALID_BIT: u8 = 1;
const STREAM_TIDAL_VOLUME_VALID_BIT: u8 = 2;
const STREAM_ETCO2_VALID_BIT: u8 = 3;

const TARGETS_PAYLOAD_LEN: usize = 6;
const TARGETS_DEPTH_OFFSET: usize = 0;
const TARGETS_RATE_OFFSET: usize = 2;
const TARGETS_TIDAL_VOLUME_OFFSET: usize = 4;

const LOG_EVENT_PAYLOAD_LEN: usize = 8;
const LOG_EVENT_LEVEL_OFFSET: usize = 0;
const LOG_EVENT_MODULE_OFFSET: usize = 1;
const LOG_EVENT_CODE_OFFSET: usize = 2;
const LOG_EVENT_ARG0_OFFSET: usize = 4;
const LOG_EVENT_ARG1_OFFSET: usize = 6;

const LOG_DAY_PAYLOAD_LEN: usize = 11;
const LOG_DAY_TOTAL_DAYS_OFFSET: usize = 0;
const LOG_DAY_VALID_OFFSET: usize = 2;
const LOG_DAY_DATE_OFFSET: usize = 3;
const LOG_DAY_RECORD_COUNT_OFFSET: usize = 7;

const STORED_LOG_PAYLOAD_LEN: usize = 12;
const STORED_LOG_TIMESTAMP_OFFSET: usize = 0;
const STORED_LOG_LEVEL_OFFSET: usize = 4;
const STORED_LOG_MODULE_OFFSET: usize = 5;
const STORED_LOG_CODE_OFFSET: usize = 6;
const STORED_LOG_ARG0_OFFSET: usize = 8;
const STORED_LOG_ARG1_OFFSET: usize = 10;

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
    StreamSample = 0x20,
    Targets = 0x21,
    LogEvent = 0x30,
    LogAck = 0x31,
    LogDayRequest = 0x32,
    LogDay = 0x33,
    StoredLogRequest = 0x34,
    StoredLog = 0x35,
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
            0x20 => Ok(Self::StreamSample),
            0x21 => Ok(Self::Targets),
            0x30 => Ok(Self::LogEvent),
            0x31 => Ok(Self::LogAck),
            0x32 => Ok(Self::LogDayRequest),
            0x33 => Ok(Self::LogDay),
            0x34 => Ok(Self::StoredLogRequest),
            0x35 => Ok(Self::StoredLog),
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
    UnknownFrameType,
    InvalidPayload,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BleFrame {
    frame_type: FrameType,
    seq: u8,
    payload: Vec<u8>,
}

impl BleFrame {
    pub fn new(frame_type: FrameType, seq: u8, payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() > MAX_PAYLOAD_LEN {
            return Err(ProtocolError::PayloadTooLong);
        }

        Ok(Self {
            frame_type,
            seq,
            payload: payload.to_vec(),
        })
    }

    pub fn frame_type(&self) -> FrameType {
        self.frame_type
    }

    pub fn seq(&self) -> u8 {
        self.seq
    }

    pub fn payload(&self) -> &[u8] {
        &self.payload
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(MIN_FRAME_LEN + self.payload.len());
        out.extend_from_slice(&MAGIC);
        out.push(VERSION);
        out.push(self.frame_type as u8);
        out.push(self.seq);
        out.push(self.payload.len() as u8);
        out.extend_from_slice(&self.payload);
        let crc = crc16_modbus(&out[VERSION_INDEX..]);
        out.push((crc & 0xFF) as u8);
        out.push((crc >> 8) as u8);
        out
    }
}

pub fn decode_frame(frame: &[u8]) -> Result<BleFrame, ProtocolError> {
    if frame.len() < MIN_FRAME_LEN {
        return Err(ProtocolError::FrameTooShort);
    }

    if frame.len() > MAX_FRAME_LEN {
        return Err(ProtocolError::BadLength);
    }

    if frame[..MAGIC_LEN] != MAGIC {
        return Err(ProtocolError::BadMagic);
    }

    if frame[VERSION_INDEX] != VERSION {
        return Err(ProtocolError::BadVersion);
    }

    let payload_len = frame[PAYLOAD_LEN_INDEX] as usize;
    if payload_len > MAX_PAYLOAD_LEN || frame.len() != MIN_FRAME_LEN + payload_len {
        return Err(ProtocolError::BadLength);
    }

    let expected_crc = read_u16_le(frame, frame.len() - 2);
    let actual_crc = crc16_modbus(&frame[VERSION_INDEX..frame.len() - CRC_LEN]);
    if expected_crc != actual_crc {
        return Err(ProtocolError::BadCrc);
    }

    Ok(BleFrame {
        frame_type: FrameType::try_from(frame[FRAME_TYPE_INDEX])?,
        seq: frame[SEQ_INDEX],
        payload: frame[PAYLOAD_INDEX..PAYLOAD_INDEX + payload_len].to_vec(),
    })
}

#[derive(Debug, Default)]
pub struct BleFrameStreamDecoder {
    buffer: Vec<u8>,
}

impl BleFrameStreamDecoder {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<BleFrame, ProtocolError>> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();

        loop {
            let Some(magic_index) = self
                .buffer
                .windows(MAGIC_LEN)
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

            if self.buffer.len() < MIN_FRAME_LEN {
                break;
            }

            let payload_len = self.buffer[PAYLOAD_LEN_INDEX] as usize;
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
            if crc & 0x0001 != 0 {
                crc = (crc >> 1) ^ 0xA001;
            } else {
                crc >>= 1;
            }
        }
    }

    crc
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceRunState {
    Idle,
    Running,
    Paused,
    Fault,
}

impl TryFrom<u8> for DeviceRunState {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Idle),
            1 => Ok(Self::Running),
            2 => Ok(Self::Paused),
            3 => Ok(Self::Fault),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CprMode {
    Unknown,
    ContinuousCompression,
    ContinuousVentilation,
    Cpr15_2,
    Cpr30_2,
    Cpr50_2,
    Ccv,
    Child,
}

impl TryFrom<u8> for CprMode {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Unknown),
            1 => Ok(Self::ContinuousCompression),
            2 => Ok(Self::ContinuousVentilation),
            3 => Ok(Self::Cpr15_2),
            4 => Ok(Self::Cpr30_2),
            5 => Ok(Self::Cpr50_2),
            6 => Ok(Self::Ccv),
            7 => Ok(Self::Child),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StatusPayload {
    pub state: DeviceRunState,
    pub mode: CprMode,
    pub runtime_seconds: u32,
    pub battery_percent: Option<u8>,
    pub fault_code: u16,
}

impl StatusPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != STATUS_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        let battery_percent = match payload[STATUS_BATTERY_PERCENT_OFFSET] {
            BATTERY_PERCENT_UNKNOWN => None,
            percent if percent <= BATTERY_PERCENT_MAX => Some(percent),
            _ => return Err(ProtocolError::InvalidPayload),
        };

        Ok(Self {
            state: DeviceRunState::try_from(payload[STATUS_STATE_OFFSET])?,
            mode: CprMode::try_from(payload[STATUS_MODE_OFFSET])?,
            runtime_seconds: read_u32_le(payload, STATUS_RUNTIME_SECONDS_OFFSET),
            battery_percent,
            fault_code: read_u16_le(payload, STATUS_FAULT_CODE_OFFSET),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StreamSamplePayload {
    pub depth_mm: Option<f32>,
    pub rate_bpm: Option<f32>,
    pub tidal_volume_ml: Option<u16>,
    pub etco2_mmhg: Option<f32>,
    pub flags: u16,
}

impl StreamSamplePayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != STREAM_SAMPLE_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        let flags = read_u16_le(payload, STREAM_FLAGS_OFFSET);

        Ok(Self {
            depth_mm: fixed_x10_if_valid(
                read_u16_le(payload, STREAM_DEPTH_OFFSET),
                flags,
                STREAM_DEPTH_VALID_BIT,
            ),
            rate_bpm: fixed_x10_if_valid(
                read_u16_le(payload, STREAM_RATE_OFFSET),
                flags,
                STREAM_RATE_VALID_BIT,
            ),
            tidal_volume_ml: value_if_valid(
                read_u16_le(payload, STREAM_TIDAL_VOLUME_OFFSET),
                flags,
                STREAM_TIDAL_VOLUME_VALID_BIT,
            ),
            etco2_mmhg: fixed_x10_if_valid(
                read_u16_le(payload, STREAM_ETCO2_OFFSET),
                flags,
                STREAM_ETCO2_VALID_BIT,
            ),
            flags,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TargetsPayload {
    pub target_depth_mm: Option<f32>,
    pub target_rate_bpm: Option<f32>,
    pub target_tidal_volume_ml: Option<u16>,
}

impl TargetsPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != TARGETS_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        Ok(Self {
            target_depth_mm: optional_fixed_x10(read_u16_le(payload, TARGETS_DEPTH_OFFSET)),
            target_rate_bpm: optional_fixed_x10(read_u16_le(payload, TARGETS_RATE_OFFSET)),
            target_tidal_volume_ml: optional_u16(read_u16_le(payload, TARGETS_TIDAL_VOLUME_OFFSET)),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogLevel {
    Warn,
    Error,
}

impl TryFrom<u8> for LogLevel {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, ProtocolError> {
        match value {
            1 => Ok(Self::Warn),
            2 => Ok(Self::Error),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LogEventPayload {
    pub level: LogLevel,
    pub module: u8,
    pub code: u16,
    pub arg0: u16,
    pub arg1: u16,
}

impl LogEventPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != LOG_EVENT_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        Ok(Self {
            level: LogLevel::try_from(payload[LOG_EVENT_LEVEL_OFFSET])?,
            module: payload[LOG_EVENT_MODULE_OFFSET],
            code: read_u16_le(payload, LOG_EVENT_CODE_OFFSET),
            arg0: read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
            arg1: read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code)
    }

    pub fn summary(&self) -> String {
        match self.code {
            0x0501 => format!(
                "无线链路状态: 参数0=0x{:04X}, 参数1=0x{:04X}",
                self.arg0, self.arg1
            ),
            _ => format!(
                "{}: 参数0=0x{:04X}, 参数1=0x{:04X}",
                self.event_label(),
                self.arg0,
                self.arg1
            ),
        }
    }
}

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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredLogPayload {
    pub timestamp_sec: u32,
    pub level: StoredLogLevel,
    pub module: u8,
    pub code: u16,
    pub arg0: u16,
    pub arg1: u16,
}

impl StoredLogPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != STORED_LOG_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        Ok(Self {
            timestamp_sec: read_u32_le(payload, STORED_LOG_TIMESTAMP_OFFSET),
            level: StoredLogLevel::try_from(payload[STORED_LOG_LEVEL_OFFSET])?,
            module: payload[STORED_LOG_MODULE_OFFSET],
            code: read_u16_le(payload, STORED_LOG_CODE_OFFSET),
            arg0: read_u16_le(payload, STORED_LOG_ARG0_OFFSET),
            arg1: read_u16_le(payload, STORED_LOG_ARG1_OFFSET),
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code)
    }

    pub fn summary(&self) -> String {
        format!(
            "{}: 参数0=0x{:04X}, 参数1=0x{:04X}",
            self.event_label(),
            self.arg0,
            self.arg1
        )
    }
}

fn log_module_label(module: u8) -> &'static str {
    match module {
        1 => "按压控制",
        2 => "通气控制",
        3 => "电池管理",
        4 => "CO2监测",
        5 => "无线通信",
        6 => "系统",
        7 => "有线手柄",
        _ => "未知模块",
    }
}

fn log_event_label(code: u16) -> &'static str {
    match code {
        0x0101 => "按压硬件故障",
        0x0102 => "按压参数异常",
        0x0103 => "按压参数变更",
        0x0104 => "按压周期记录",
        0x0105 => "按压模式变更",
        0x0106 => "按压通气联动",
        0x0107 => "按压停止",
        0x0201 => "通气硬件故障",
        0x0202 => "通气参数变更",
        0x0203 => "通气输出记录",
        0x0301 => "低电量",
        0x0302 => "电池热插拔",
        0x0303 => "充电状态",
        0x0401 => "CO2硬件故障",
        0x0402 => "CO2采样",
        0x0403 => "CO2状态变更",
        0x0501 => "无线链路状态",
        0x0601 => "初始化完成",
        0x0602 => "开机",
        0x0603 => "系统硬件故障",
        0x06FF => "系统告警",
        0x0701 => "手柄热插拔",
        0x0702 => "手柄电源变更",
        0x0703 => "手柄参数设置",
        0x0704 => "手柄启动",
        0x0705 => "手柄停止",
        0x0706 => "手柄关机",
        0x0707 => "手柄通信异常",
        _ => "未知事件",
    }
}

fn fixed_x10_if_valid(value: u16, flags: u16, valid_bit: u8) -> Option<f32> {
    value_if_valid(value, flags, valid_bit).map(|value| value as f32 / 10.0)
}

fn value_if_valid(value: u16, flags: u16, valid_bit: u8) -> Option<u16> {
    if flags & (1u16 << valid_bit) == 0 {
        None
    } else {
        Some(value)
    }
}

fn optional_fixed_x10(value: u16) -> Option<f32> {
    (value != OPTIONAL_U16_INVALID).then_some(value as f32 / 10.0)
}

fn optional_u16(value: u16) -> Option<u16> {
    (value != OPTIONAL_U16_INVALID).then_some(value)
}

fn read_u16_le(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
}

fn read_u32_le(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_frame_is_valid_and_short() {
        let frame = BleFrame::new(FrameType::Hello, 7, &[]).unwrap();
        let encoded = frame.encode();
        assert_eq!(&encoded[..2], &MAGIC);
        assert_eq!(encoded.len(), 8);
        assert_eq!(decode_frame(&encoded).unwrap(), frame);
    }

    #[test]
    fn frame_accessors_expose_validated_contents() {
        let payload = [0x10, 0x20, 0x30];
        let frame = BleFrame::new(FrameType::Ack, 9, &payload).unwrap();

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
        let frame = BleFrame::new(FrameType::Hello, 7, &[]).unwrap();

        assert_eq!(
            frame.encode(),
            vec![0xAA, 0x56, 0x01, 0x01, 0x07, 0x00, 0x52, 0x28]
        );
    }

    #[test]
    fn auth_request_round_trips_six_digit_pairing_pin() {
        let frame = BleFrame::new(FrameType::AuthRequest, 8, b"123456").unwrap();
        let encoded = frame.encode();

        assert_eq!(decode_frame(&encoded).unwrap(), frame);
        assert_eq!(frame.payload(), b"123456");
    }

    #[test]
    fn rejects_payload_longer_than_twelve_bytes() {
        let err = BleFrame::new(FrameType::StreamSample, 1, &[0; 13]).unwrap_err();
        assert_eq!(err, ProtocolError::PayloadTooLong);
    }

    #[test]
    fn decodes_status_payload() {
        let payload = [0x01, 0x04, 0x2A, 0x00, 0x00, 0x00, 82, 0x00, 0x00];
        let status = StatusPayload::decode(&payload).unwrap();
        assert_eq!(status.state, DeviceRunState::Running);
        assert_eq!(status.mode, CprMode::Cpr30_2);
        assert_eq!(status.runtime_seconds, 42);
        assert_eq!(status.battery_percent, Some(82));
        assert_eq!(status.fault_code, 0);
    }

    #[test]
    fn detects_crc_mismatch() {
        let frame = BleFrame::new(FrameType::GetStatus, 3, &[]).unwrap();
        let mut encoded = frame.encode();
        let last = encoded.len() - 1;
        encoded[last] ^= 0x80;
        assert_eq!(decode_frame(&encoded).unwrap_err(), ProtocolError::BadCrc);
    }

    #[test]
    fn stream_decoder_reassembles_split_frame() {
        let encoded = BleFrame::new(FrameType::Status, 7, &[0; STATUS_PAYLOAD_LEN])
            .unwrap()
            .encode();
        let mut decoder = BleFrameStreamDecoder::default();

        assert!(decoder.push(&encoded[..5]).is_empty());
        assert_eq!(decoder.push(&encoded[5..]), vec![decode_frame(&encoded)]);
    }

    #[test]
    fn stream_decoder_separates_concatenated_frames() {
        let hello_ack = BleFrame::new(FrameType::HelloAck, 1, &[1, 1, 0, 0, 1])
            .unwrap()
            .encode();
        let status = BleFrame::new(FrameType::Status, 2, &[0; STATUS_PAYLOAD_LEN])
            .unwrap()
            .encode();
        let mut combined = hello_ack.clone();
        combined.extend_from_slice(&status);
        let mut decoder = BleFrameStreamDecoder::default();

        assert_eq!(
            decoder.push(&combined),
            vec![decode_frame(&hello_ack), decode_frame(&status)]
        );
    }

    #[test]
    fn decodes_stream_sample_payload_with_validity_flags() {
        let payload = [0x31, 0x01, 0x38, 0x04, 0xF4, 0x01, 0x63, 0x01, 0x0B, 0x00];

        let sample = StreamSamplePayload::decode(&payload).unwrap();

        assert_eq!(sample.depth_mm, Some(30.5));
        assert_eq!(sample.rate_bpm, Some(108.0));
        assert_eq!(sample.tidal_volume_ml, None);
        assert_eq!(sample.etco2_mmhg, Some(35.5));
        assert_eq!(sample.flags, 0x000B);
    }

    #[test]
    fn decodes_targets_payload() {
        let payload = [0x90, 0x01, 0x4C, 0x04, 0xF4, 0x01];
        let targets = TargetsPayload::decode(&payload).unwrap();

        assert_eq!(targets.target_depth_mm, Some(40.0));
        assert_eq!(targets.target_rate_bpm, Some(110.0));
        assert_eq!(targets.target_tidal_volume_ml, Some(500));
    }

    #[test]
    fn decodes_log_event_payload() {
        let payload = [0x02, 0x05, 0x01, 0x05, 0x34, 0x12, 0x78, 0x56];

        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.level, LogLevel::Error);
        assert_eq!(log.module, 0x05);
        assert_eq!(log.code, 0x0501);
        assert_eq!(log.arg0, 0x1234);
        assert_eq!(log.arg1, 0x5678);
        assert_eq!(log.module_label(), "无线通信");
        assert_eq!(log.event_label(), "无线链路状态");
        assert_eq!(log.summary(), "无线链路状态: 参数0=0x1234, 参数1=0x5678");
    }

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
    fn decodes_stored_log_payload_with_info_level() {
        let payload = [0x80, 0x4F, 0x78, 0x6A, 0, 6, 0x02, 0x06, 1, 0, 2, 0];
        let log = StoredLogPayload::decode(&payload).unwrap();

        assert_eq!(log.level, StoredLogLevel::Info);
        assert_eq!(log.code, 0x0602);
    }
}
