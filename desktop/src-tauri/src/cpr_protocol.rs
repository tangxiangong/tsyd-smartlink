use crate::device_protocol::{self, DeviceFrame, DeviceFrameStreamDecoder};
use serde::Serialize;
use zeroize::Zeroize;

pub use crate::device_protocol::{
    MAGIC, MAX_FRAME_LEN, MAX_PAYLOAD_LEN, MIN_FRAME_LEN, VERSION_MAJOR, VERSION_MINOR,
    crc16_modbus,
};

pub const CPR_PROFILE_ID: u16 = 1;
pub const INFUSION_PROFILE_ID: u16 = 2;
pub const INJECTION_PROFILE_ID: u16 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AlarmLifecycle {
    Active,
    Transient,
}

const STATUS_PAYLOAD_LEN: usize = 10;
const STATUS_STATE_OFFSET: usize = 0;
const STATUS_MODE_OFFSET: usize = 1;
const STATUS_RUNTIME_SECONDS_OFFSET: usize = 2;
const STATUS_BATTERY_PERCENT_OFFSET: usize = 6;
const STATUS_FAULT_CODE_OFFSET: usize = 7;
const STATUS_CHARGE_STATE_OFFSET: usize = 9;
const BATTERY_PERCENT_UNKNOWN: u8 = 255;
const BATTERY_PERCENT_MAX: u8 = 100;
const BATTERY_PAYLOAD_LEN: usize = 7;
const BATTERY_SOH_OFFSET: usize = 0;
const BATTERY_CYCLE_COUNT_OFFSET: usize = 1;
const BATTERY_REMAINING_CAPACITY_OFFSET: usize = 3;
const BATTERY_FULL_CHARGE_CAPACITY_OFFSET: usize = 5;

const HELLO_ACK_HEADER_LEN: usize = 5;
const HELLO_ACK_MODEL_MAX_LEN: usize = 16;
const HELLO_ACK_SERIAL_SUFFIX_LEN: usize = 8;

const SETUP_AUTH_CHALLENGE_PAYLOAD_LEN: usize = 26;
const SETUP_AUTH_CHALLENGE_SESSION_ID_OFFSET: usize = 0;
const SETUP_AUTH_CHALLENGE_NONCE_OFFSET: usize = 4;
const SETUP_AUTH_CHALLENGE_NONCE_LEN: usize = 16;
const SETUP_AUTH_CHALLENGE_STA_MAC_OFFSET: usize = 20;
const SETUP_AUTH_CHALLENGE_STA_MAC_LEN: usize = 6;
const SETUP_AUTH_PROOF_PAYLOAD_LEN: usize = 32;

const STREAM_SAMPLE_PAYLOAD_LEN: usize = 14;
const STREAM_DEPTH_OFFSET: usize = 0;
const STREAM_RATE_OFFSET: usize = 2;
const STREAM_TIDAL_VOLUME_OFFSET: usize = 4;
const STREAM_ETCO2_OFFSET: usize = 6;
const STREAM_RESPIRATION_RATE_OFFSET: usize = 8;
const STREAM_SPO2_OFFSET: usize = 10;
const STREAM_PULSE_RATE_OFFSET: usize = 11;
const STREAM_FLAGS_OFFSET: usize = 13;
const OPTIONAL_U16_INVALID: u16 = 0xFFFF;
const SUPPORTED_STATUS_FAULT_CODES: &[u16] = &[
    0x0000, 0x0110, 0x0306, 0x0405, 0x0605, 0x0101, 0x0601, 0x010c, 0x010d, 0x010e, 0x010f, 0x0304,
    0x0305, 0x0404, 0x0503,
];
const STREAM_DEPTH_VALID_BIT: u8 = 0;
const STREAM_RATE_VALID_BIT: u8 = 1;
const STREAM_TIDAL_VOLUME_VALID_BIT: u8 = 2;
const STREAM_ETCO2_VALID_BIT: u8 = 3;
const STREAM_SPO2_VALID_BIT: u8 = 4;
const STREAM_PULSE_RATE_VALID_BIT: u8 = 5;
const STREAM_RESPIRATION_RATE_VALID_BIT: u8 = 6;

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
/// Profile 3 STORED_LOG: 16-byte event header, then rate, VTBD, total and dose.
const INJECTION_STORED_LOG_PAYLOAD_LEN: usize = 32;
/// Profile 3 STORED_LOG_DETAIL: size, pressure, dose unit, stages, brand text.
const INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN: usize = 32;
const INJECTION_BRAND_CAPACITY: usize = INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN - 6;
/// Firmware `cst_cDoseUnit_List`, indexed by the stored dose unit.
const INJECTION_DOSE_UNITS: [&str; 55] = [
    "g/kg/min",
    "g/min",
    "g/kg/h",
    "g/kg/24h",
    "g/h",
    "g/24h",
    "ug/kg/min",
    "ug/min",
    "ug/kg/h",
    "ug/kg/24h",
    "ug/h",
    "ug/24h",
    "mg/kg/min",
    "mg/min",
    "mg/kg/h",
    "mg/kg/24h",
    "mg/h",
    "mg/24h",
    "ng/kg/min",
    "ng/min",
    "ng/kg/h",
    "ng/kg/24h",
    "ng/h",
    "ng/24h",
    "U/kg/min",
    "U/min",
    "U/kg/h",
    "U/kg/24h",
    "U/h",
    "U/24h",
    "kU/kg/min",
    "kU/min",
    "kU/kg/h",
    "kU/kg/24h",
    "kU/h",
    "kU/24h",
    "ml/h",
    "nmol/kg/min",
    "nmol/min",
    "nmol/kg/h",
    "nmol/kg/24h",
    "nmol/h",
    "nmol/24h",
    "mol/kg/min",
    "mol/min",
    "mol/kg/h",
    "mol/kg/24h",
    "mol/h",
    "mol/24h",
    "kmol/kg/min",
    "kmol/min",
    "kmol/kg/h",
    "kmol/kg/24h",
    "kmol/h",
    "kmol/24h",
];
const INJECTION_SYRINGE_SIZES_ML: [u8; 7] = [1, 2, 5, 10, 20, 30, 50];
const INJECTION_MODE_NAMES: [&str; 8] = [
    "速度模式",
    "微量模式",
    "时间模式",
    "药物模式",
    "体重模式",
    "编程模式",
    "间断给药",
    "新生儿模式",
];
/// 规范日志模块目录的条目数，与固件 `LOG_LFS_MODULE_COUNT` 一致。
pub const LOG_MODULE_COUNT: usize = 7;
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
const STORED_LOG_TIMESTAMP_OFFSET: usize = 0;
const STORED_LOG_LEVEL_OFFSET: usize = 4;
const STORED_LOG_MODULE_OFFSET: usize = 5;
const STORED_LOG_CODE_OFFSET: usize = 6;
const STORED_LOG_ARG0_OFFSET: usize = 8;
const STORED_LOG_ARG1_OFFSET: usize = 10;
pub(crate) const SUPPORTED_LOG_EVENT_CODES: &[u16] = &[
    0x0101, 0x0102, 0x0103, 0x0104, 0x0105, 0x0106, 0x0107, 0x0108, 0x0109, 0x010a, 0x010b, 0x010c,
    0x010d, 0x010e, 0x010f, 0x0110, 0x0201, 0x0202, 0x0203, 0x0301, 0x0302, 0x0303, 0x0304, 0x0305,
    0x0306, 0x0401, 0x0402, 0x0403, 0x0404, 0x0405, 0x0501, 0x0502, 0x0503, 0x0601, 0x0602, 0x0603,
    0x0604, 0x0605, 0x0606, 0x0607, 0x0608, 0x0609, 0x060a, 0x060b, 0x0701, 0x0702, 0x0703, 0x0704,
    0x0705, 0x0706, 0x0707, 0x0708, 0x0709, 0x070a,
];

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
            0x7F => Ok(Self::Error),
            _ => Err(ProtocolError::UnknownFrameType),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionCloseReason {
    Shutdown,
    BluetoothDisabled,
    WifiDisabled,
    RadioRestart,
}

impl SessionCloseReason {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        match payload {
            [0x01] => Ok(Self::Shutdown),
            [0x02] => Ok(Self::BluetoothDisabled),
            [0x03] => Ok(Self::WifiDisabled),
            [0x04] => Ok(Self::RadioRestart),
            _ => Err(ProtocolError::InvalidPayload),
        }
    }

    pub const fn event_reason(self) -> &'static str {
        match self {
            Self::Shutdown => "shutdown",
            Self::BluetoothDisabled => "bluetoothDisabled",
            Self::WifiDisabled => "wifiDisabled",
            Self::RadioRestart => "radioRestart",
        }
    }

    pub const fn message(self) -> &'static str {
        match self {
            Self::Shutdown => "设备已关机",
            Self::BluetoothDisabled => "设备蓝牙已关闭",
            Self::WifiDisabled => "设备 Wi-Fi 已关闭",
            Self::RadioRestart => "设备无线模块正在重启",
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

impl From<device_protocol::ProtocolError> for ProtocolError {
    fn from(error: device_protocol::ProtocolError) -> Self {
        match error {
            device_protocol::ProtocolError::PayloadTooLong => Self::PayloadTooLong,
            device_protocol::ProtocolError::FrameTooShort => Self::FrameTooShort,
            device_protocol::ProtocolError::BadMagic => Self::BadMagic,
            device_protocol::ProtocolError::BadVersion => Self::BadVersion,
            device_protocol::ProtocolError::BadLength => Self::BadLength,
            device_protocol::ProtocolError::BadCrc => Self::BadCrc,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CprFrame {
    profile_id: u16,
    frame_type: FrameType,
    seq: u8,
    payload: Vec<u8>,
}

impl CprFrame {
    pub fn new(frame_type: FrameType, seq: u8, payload: &[u8]) -> Result<Self, ProtocolError> {
        Self::new_for_profile(CPR_PROFILE_ID, frame_type, seq, payload)
    }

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
        .expect("CprFrame payload was validated at construction")
    }
}

impl TryFrom<&DeviceFrame> for CprFrame {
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

pub fn decode_frame(frame: &[u8]) -> Result<CprFrame, ProtocolError> {
    let generic = device_protocol::decode_frame(frame)?;
    CprFrame::try_from(&generic)
}

#[derive(Debug, Default)]
pub struct CprFrameStreamDecoder {
    generic: DeviceFrameStreamDecoder,
}

impl CprFrameStreamDecoder {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<CprFrame, ProtocolError>> {
        self.generic
            .push(chunk)
            .into_iter()
            .map(|result| {
                let generic = result.map_err(ProtocolError::from)?;
                CprFrame::try_from(&generic)
            })
            .collect()
    }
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
pub enum BatteryChargeState {
    NotCharging,
    Charging,
    Complete,
}

impl BatteryChargeState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotCharging => "notCharging",
            Self::Charging => "charging",
            Self::Complete => "complete",
        }
    }
}

impl TryFrom<u8> for BatteryChargeState {
    type Error = ProtocolError;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::NotCharging),
            1 => Ok(Self::Charging),
            2 => Ok(Self::Complete),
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
    pub charge_state: BatteryChargeState,
}

impl StatusPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != STATUS_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }
        let fault_code = read_u16_le(payload, STATUS_FAULT_CODE_OFFSET);
        if !SUPPORTED_STATUS_FAULT_CODES.contains(&fault_code) {
            return Err(ProtocolError::InvalidPayload);
        }
        let state = DeviceRunState::try_from(payload[STATUS_STATE_OFFSET])?;
        if (state == DeviceRunState::Fault) != (fault_code != 0) {
            return Err(ProtocolError::InvalidPayload);
        }
        let mode = CprMode::try_from(payload[STATUS_MODE_OFFSET])?;
        if state != DeviceRunState::Running && mode != CprMode::Unknown {
            return Err(ProtocolError::InvalidPayload);
        }

        let battery_percent = match payload[STATUS_BATTERY_PERCENT_OFFSET] {
            BATTERY_PERCENT_UNKNOWN => None,
            percent if percent <= BATTERY_PERCENT_MAX => Some(percent),
            _ => return Err(ProtocolError::InvalidPayload),
        };

        Ok(Self {
            state,
            mode,
            runtime_seconds: read_u32_le(payload, STATUS_RUNTIME_SECONDS_OFFSET),
            battery_percent,
            fault_code,
            charge_state: BatteryChargeState::try_from(payload[STATUS_CHARGE_STATE_OFFSET])?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatteryPayload {
    pub state_of_health_percent: Option<u8>,
    pub cycle_count: Option<u16>,
    pub remaining_capacity_mah: Option<u16>,
    pub full_charge_capacity_mah: Option<u16>,
}

impl BatteryPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != BATTERY_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        let state_of_health_percent = match payload[BATTERY_SOH_OFFSET] {
            BATTERY_PERCENT_UNKNOWN => None,
            percent if percent <= BATTERY_PERCENT_MAX => Some(percent),
            _ => return Err(ProtocolError::InvalidPayload),
        };
        let optional_u16 = |offset| match read_u16_le(payload, offset) {
            OPTIONAL_U16_INVALID => None,
            value => Some(value),
        };

        Ok(Self {
            state_of_health_percent,
            cycle_count: optional_u16(BATTERY_CYCLE_COUNT_OFFSET),
            remaining_capacity_mah: optional_u16(BATTERY_REMAINING_CAPACITY_OFFSET),
            full_charge_capacity_mah: optional_u16(BATTERY_FULL_CHARGE_CAPACITY_OFFSET),
        })
    }
}

/// Device calendar days use UTC+8; durations are measured by the firmware.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTimeDetails {
    pub first_day: u32,
    pub status: &'static str,
    pub total_seconds: Option<u64>,
    pub day_seconds: [Option<u32>; 7],
}

#[derive(Debug, PartialEq, Eq)]
pub struct UsageTimePage {
    page: u8,
    status: u8,
    known: bool,
    pub token: u8,
    first_day: u32,
    total: u64,
    days: [u32; 3],
}

impl UsageTimePage {
    pub fn decode(payload: &[u8], expected_page: u8) -> Result<Self, ProtocolError> {
        if payload.len() != 28
            || expected_page > 2
            || payload[0] != expected_page
            || payload[1] > 2
            || payload[2] > 1
            || (payload[1] == 1 && payload[2] == 0)
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let total = u64::from_le_bytes(
            payload[8..16]
                .try_into()
                .map_err(|_| ProtocolError::InvalidPayload)?,
        );
        let first_day = read_u32_le(payload, 4);
        let days = std::array::from_fn(|i| read_u32_le(payload, 16 + i * 4));
        if total > 9_007_199_254_740_991
            || first_day > 99_999_994
            || (expected_page == 2 && (days[1] != 0 || days[2] != 0))
            || (payload[2] == 0 && (total != 0 || days.iter().any(|day| *day != 0)))
        {
            return Err(ProtocolError::InvalidPayload);
        }
        Ok(Self {
            page: payload[0],
            status: payload[1],
            known: payload[2] == 1,
            token: payload[3],
            first_day,
            total,
            days,
        })
    }

    pub fn combine(self, second: Self, third: Self) -> Result<UsageTimeDetails, ProtocolError> {
        if self.page != 0
            || second.page != 1
            || third.page != 2
            || [&second, &third].iter().any(|page| {
                self.token != page.token
                    || self.first_day != page.first_day
                    || self.total != page.total
                    || self.status != page.status
                    || self.known != page.known
            })
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let days = [
            self.days[0],
            self.days[1],
            self.days[2],
            second.days[0],
            second.days[1],
            second.days[2],
            third.days[0],
        ];
        if days.iter().map(|day| u64::from(*day)).sum::<u64>() > self.total {
            return Err(ProtocolError::InvalidPayload);
        }
        Ok(UsageTimeDetails {
            first_day: self.first_day,
            status: match self.status {
                0 => "loading",
                1 => "ready",
                _ => "storageError",
            },
            total_seconds: self.known.then_some(self.total),
            day_seconds: days.map(|day| self.known.then_some(day)),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelloAckPayload {
    pub profile_id: u16,
    pub firmware_major: u8,
    pub firmware_minor: u8,
    pub firmware_patch: u8,
    pub model: String,
    pub product_number_value: Option<String>,
}

impl HelloAckPayload {
    pub fn decode(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() < HELLO_ACK_HEADER_LEN {
            return Err(ProtocolError::InvalidPayload);
        }
        let model_len = usize::from(payload[3]);
        let suffix_len = usize::from(payload[4]);
        if !(1..=HELLO_ACK_MODEL_MAX_LEN).contains(&model_len)
            || (suffix_len != 0 && suffix_len != HELLO_ACK_SERIAL_SUFFIX_LEN)
            || payload.len() != HELLO_ACK_HEADER_LEN + model_len + suffix_len
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let model_bytes = &payload[HELLO_ACK_HEADER_LEN..HELLO_ACK_HEADER_LEN + model_len];
        let suffix = &payload[HELLO_ACK_HEADER_LEN + model_len..];
        if !model_bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
            || !suffix.iter().all(u8::is_ascii_digit)
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let model = std::str::from_utf8(model_bytes)
            .map_err(|_| ProtocolError::InvalidPayload)?
            .to_owned();
        let product_number_value = if suffix.is_empty() {
            None
        } else {
            let suffix = std::str::from_utf8(suffix).map_err(|_| ProtocolError::InvalidPayload)?;
            Some(format!("{model}{suffix}"))
        };
        Ok(Self {
            profile_id,
            firmware_major: payload[0],
            firmware_minor: payload[1],
            firmware_patch: payload[2],
            model,
            product_number_value,
        })
    }

    pub fn firmware(&self) -> String {
        format!(
            "{}.{}.{}",
            self.firmware_major, self.firmware_minor, self.firmware_patch
        )
    }

    pub fn product_number(&self) -> Option<String> {
        self.product_number_value.clone()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SetupAuthChallengePayload {
    pub session_id: u32,
    pub nonce: [u8; SETUP_AUTH_CHALLENGE_NONCE_LEN],
    pub sta_mac: [u8; SETUP_AUTH_CHALLENGE_STA_MAC_LEN],
}

impl SetupAuthChallengePayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != SETUP_AUTH_CHALLENGE_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }
        let mut nonce = [0; SETUP_AUTH_CHALLENGE_NONCE_LEN];
        nonce.copy_from_slice(
            &payload[SETUP_AUTH_CHALLENGE_NONCE_OFFSET
                ..SETUP_AUTH_CHALLENGE_NONCE_OFFSET + SETUP_AUTH_CHALLENGE_NONCE_LEN],
        );
        let mut sta_mac = [0; SETUP_AUTH_CHALLENGE_STA_MAC_LEN];
        sta_mac.copy_from_slice(
            &payload[SETUP_AUTH_CHALLENGE_STA_MAC_OFFSET
                ..SETUP_AUTH_CHALLENGE_STA_MAC_OFFSET + SETUP_AUTH_CHALLENGE_STA_MAC_LEN],
        );
        Ok(Self {
            session_id: read_u32_le(payload, SETUP_AUTH_CHALLENGE_SESSION_ID_OFFSET),
            nonce,
            sta_mac,
        })
    }
}

pub fn wifi_provision_ack_frame(seq: u8, session_id: u32) -> Result<CprFrame, ProtocolError> {
    CprFrame::new(FrameType::WifiProvisionAck, seq, &session_id.to_le_bytes())
}

pub fn setup_auth_proof_frame(
    seq: u8,
    proof: &[u8; SETUP_AUTH_PROOF_PAYLOAD_LEN],
) -> Result<CprFrame, ProtocolError> {
    CprFrame::new(FrameType::SetupAuthProof, seq, proof)
}

pub fn wifi_onboarding_cancel_frame(
    seq: u8,
    session_id: u32,
    reason: u8,
) -> Result<CprFrame, ProtocolError> {
    let mut payload = [0; 5];
    payload[..4].copy_from_slice(&session_id.to_le_bytes());
    payload[4] = reason;
    CprFrame::new(FrameType::WifiOnboardingCancel, seq, &payload)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StreamSamplePayload {
    pub depth_mm: Option<f32>,
    pub rate_bpm: Option<f32>,
    pub tidal_volume_ml: Option<u16>,
    pub etco2_mmhg: Option<f32>,
    pub respiration_rate_bpm: Option<u16>,
    pub spo2_percent: Option<u8>,
    pub pulse_rate_bpm: Option<u16>,
    pub flags: u8,
}

impl StreamSamplePayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        if payload.len() != STREAM_SAMPLE_PAYLOAD_LEN {
            return Err(ProtocolError::InvalidPayload);
        }

        let flags = payload[STREAM_FLAGS_OFFSET];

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
            respiration_rate_bpm: value_if_valid(
                read_u16_le(payload, STREAM_RESPIRATION_RATE_OFFSET),
                flags,
                STREAM_RESPIRATION_RATE_VALID_BIT,
            ),
            spo2_percent: u8_if_valid(payload[STREAM_SPO2_OFFSET], flags, STREAM_SPO2_VALID_BIT),
            pulse_rate_bpm: value_if_valid(
                read_u16_le(payload, STREAM_PULSE_RATE_OFFSET),
                flags,
                STREAM_PULSE_RATE_VALID_BIT,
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
        let module = payload[LOG_EVENT_MODULE_OFFSET];
        let code = read_u16_le(payload, LOG_EVENT_CODE_OFFSET);
        if !(1..=7).contains(&module)
            || module != (code >> 8) as u8
            || !SUPPORTED_LOG_EVENT_CODES.contains(&code)
            || ((0x010c..=0x010e).contains(&code)
                && (!optical_alarm_live_valid(
                    read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
                    read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
                ) || (read_u16_le(payload, LOG_EVENT_ARG0_OFFSET) & 0xff) != code - 0x010b))
            || (code == 0x060b
                && !active_alarm_live_details_valid(
                    read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
                    read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
                ))
        {
            return Err(ProtocolError::InvalidPayload);
        }

        Ok(Self {
            level: LogLevel::try_from(payload[LOG_EVENT_LEVEL_OFFSET])?,
            module,
            code,
            arg0: read_u16_le(payload, LOG_EVENT_ARG0_OFFSET),
            arg1: read_u16_le(payload, LOG_EVENT_ARG1_OFFSET),
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code, self.arg0, self.arg1)
    }

    pub fn summary(&self) -> String {
        log_event_summary(self.code, self.arg0, self.arg1)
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
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_for_profile(CPR_PROFILE_ID, payload)
    }

    pub fn decode_for_profile(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        let module_count = if profile_id == INFUSION_PROFILE_ID {
            2
        } else {
            LOG_MODULE_COUNT
        };
        let expected_len = if profile_id == INFUSION_PROFILE_ID {
            module_count * 4
        } else {
            LOG_MODULE_USAGE_PAYLOAD_LEN
        };
        if payload.len() != expected_len {
            return Err(ProtocolError::InvalidPayload);
        }
        let module_records = (0..module_count)
            .map(|index| read_u32_le(payload, index * 4))
            .collect();
        Ok(Self { module_records })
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

/// Read newest physical records first, matching the pump screen even after RTC changes.
pub fn stored_log_index(record_count: u32, offset: u32) -> u32 {
    record_count - 1 - offset
}

/// Profile 3 record values shown on the pump's record detail page.
///
/// Dose fields are meaningful only in drug/weight modes and stage fields only
/// in program mode; the firmware leaves them unset otherwise.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InjectionLogDetail {
    /// 0.01 mL/h.
    pub rate: u32,
    /// 0.01 mL.
    pub vtbd: u32,
    /// 0.01 mL.
    pub total: u32,
    /// 0.01 of `dose_unit`.
    pub dose: u32,
    pub syringe_size: u8,
    pub pressure_level: u8,
    pub dose_unit: u8,
    pub stage: u8,
    pub stage_count: u8,
    brand: [u8; INJECTION_BRAND_CAPACITY],
    brand_len: u8,
}

impl InjectionLogDetail {
    /// `values` are rate, VTBD, total and dose; `fields` are syringe size,
    /// pressure level, dose unit, stage and stage count. Brand text beyond the
    /// wire capacity is cut at a character boundary.
    pub fn new(values: [u32; 4], fields: [u8; 5], brand: &str) -> Self {
        let mut len = brand.len().min(INJECTION_BRAND_CAPACITY);
        while !brand.is_char_boundary(len) {
            len -= 1;
        }
        let mut bytes = [0u8; INJECTION_BRAND_CAPACITY];
        bytes[..len].copy_from_slice(&brand.as_bytes()[..len]);
        let [rate, vtbd, total, dose] = values;
        let [syringe_size, pressure_level, dose_unit, stage, stage_count] = fields;
        Self {
            rate,
            vtbd,
            total,
            dose,
            syringe_size,
            pressure_level,
            dose_unit,
            stage,
            stage_count,
            brand: bytes,
            brand_len: len as u8,
        }
    }

    /// Combines the value tail of a Profile 3 STORED_LOG with its STORED_LOG_DETAIL.
    pub fn decode(stored_log: &[u8], detail: &[u8]) -> Result<Self, ProtocolError> {
        if stored_log.len() != INJECTION_STORED_LOG_PAYLOAD_LEN
            || detail.len() != INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN
            || usize::from(detail[5]) > INJECTION_BRAND_CAPACITY
        {
            return Err(ProtocolError::InvalidPayload);
        }
        let brand = std::str::from_utf8(&detail[6..6 + usize::from(detail[5])])
            .map_err(|_| ProtocolError::InvalidPayload)?;
        Ok(Self::new(
            [16, 20, 24, 28].map(|offset| read_u32_le(stored_log, offset)),
            [detail[0], detail[1], detail[2], detail[3], detail[4]],
            brand,
        ))
    }

    pub fn brand(&self) -> &str {
        std::str::from_utf8(&self.brand[..usize::from(self.brand_len)]).unwrap_or("")
    }

    pub fn syringe_size_ml(&self) -> Option<u8> {
        INJECTION_SYRINGE_SIZES_ML
            .get(usize::from(self.syringe_size))
            .copied()
    }

    /// Detail page conversion: `50 + level * 5` kPa, levels 0..=20.
    pub fn pressure_kpa(&self) -> Option<u16> {
        (self.pressure_level <= 20).then(|| 50 + u16::from(self.pressure_level) * 5)
    }

    /// Detail fields in the same order and wording as the desktop and mini
    /// program `injectionLogSummary`.
    pub fn summary(&self, mode: u16) -> String {
        let hundredths = |value: u32| format!("{}.{:02}", value / 100, value % 100);
        let mut parts = vec![
            format!("速度 {} mL/h", hundredths(self.rate)),
            format!("待入量 {} mL", hundredths(self.vtbd)),
            format!("已入量 {} mL", hundredths(self.total)),
        ];
        if matches!(mode, 3 | 4) {
            let unit = INJECTION_DOSE_UNITS
                .get(usize::from(self.dose_unit))
                .map_or(String::new(), |unit| format!(" {unit}"));
            parts.push(format!("剂量 {}{unit}", hundredths(self.dose)));
        }
        if let Some(kpa) = self.pressure_kpa() {
            parts.push(format!("压力等级 {kpa} kPa"));
        }
        let syringe = [
            self.brand().trim().to_string(),
            self.syringe_size_ml()
                .map_or(String::new(), |size| format!("{size} mL")),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
        if !syringe.is_empty() {
            parts.push(format!("注射器 {syringe}"));
        }
        if mode == 5 && (1..=12).contains(&self.stage_count) && self.stage < self.stage_count {
            parts.push(format!("阶段 {}/{}", self.stage + 1, self.stage_count));
        }
        parts.join("；")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InjectionLogDetailDto {
    rate: u32,
    vtbd: u32,
    total: u32,
    dose: u32,
    syringe_size: u8,
    pressure_level: u8,
    dose_unit: u8,
    stage: u8,
    stage_count: u8,
    brand: String,
}

impl From<InjectionLogDetail> for InjectionLogDetailDto {
    fn from(detail: InjectionLogDetail) -> Self {
        Self {
            rate: detail.rate,
            vtbd: detail.vtbd,
            total: detail.total,
            dose: detail.dose,
            syringe_size: detail.syringe_size,
            pressure_level: detail.pressure_level,
            dose_unit: detail.dose_unit,
            stage: detail.stage,
            stage_count: detail.stage_count,
            brand: detail.brand().to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredLogPayload {
    pub flags: u16,
    pub data_len: u8,
    pub data: [u8; 20],
    /// Profile 3 carries the physical record date; other profiles use the day envelope.
    pub date_yyyymmdd: Option<u32>,
    pub timestamp_sec: u32,
    pub level: StoredLogLevel,
    pub module: u8,
    pub code: u16,
    pub arg0: u16,
    pub arg1: u16,
    /// Profile 3 only, attached after the STORED_LOG_DETAIL round trip.
    pub injection: Option<InjectionLogDetail>,
}

impl StoredLogPayload {
    pub fn decode(payload: &[u8]) -> Result<Self, ProtocolError> {
        Self::decode_for_profile(CPR_PROFILE_ID, payload)
    }

    pub fn decode_for_profile(profile_id: u16, payload: &[u8]) -> Result<Self, ProtocolError> {
        let expected_len = if profile_id == INJECTION_PROFILE_ID {
            INJECTION_STORED_LOG_PAYLOAD_LEN
        } else if profile_id == CPR_PROFILE_ID {
            31
        } else {
            STORED_LOG_PAYLOAD_LEN
        };
        if payload.len() != expected_len {
            return Err(ProtocolError::InvalidPayload);
        }
        let module = payload[STORED_LOG_MODULE_OFFSET];
        let code = read_u16_le(payload, STORED_LOG_CODE_OFFSET);
        let supported = if profile_id == INJECTION_PROFILE_ID {
            (1..=4).contains(&module)
                && (1..=16).contains(&(code & 255))
                && read_u16_le(payload, 8) <= 2
                && read_u16_le(payload, 10) <= 7
                && (read_u32_le(payload, 0) < 86400 || read_u32_le(payload, 0) == u32::MAX)
        } else if profile_id == INFUSION_PROFILE_ID {
            matches!(code, 0x0101..=0x0102 | 0x0105..=0x0107 | 0x0109..=0x010A | 0x0201..=0x0214)
                && matches!(module, 1 | 2)
        } else {
            (1..=7).contains(&module) && SUPPORTED_LOG_EVENT_CODES.contains(&code)
        };
        if module != (code >> 8) as u8 || !supported {
            return Err(ProtocolError::InvalidPayload);
        }

        let mut data = [0u8; 20];
        let (flags, data_len) = if profile_id == CPR_PROFILE_ID {
            if payload[10] > 20 || code == 0x0104 {
                return Err(ProtocolError::InvalidPayload);
            }
            data.copy_from_slice(&payload[11..31]);
            let flags = read_u16_le(payload, 8);
            if !mcc_history_details_valid(code, flags, &data[..usize::from(payload[10])]) {
                return Err(ProtocolError::InvalidPayload);
            }
            (flags, payload[10])
        } else {
            (0, 0)
        };
        Ok(Self {
            flags,
            data_len,
            data,
            date_yyyymmdd: (profile_id == INJECTION_PROFILE_ID).then(|| read_u32_le(payload, 12)),
            timestamp_sec: read_u32_le(payload, STORED_LOG_TIMESTAMP_OFFSET),
            level: StoredLogLevel::try_from(payload[STORED_LOG_LEVEL_OFFSET])?,
            module,
            code,
            arg0: read_u16_le(
                payload,
                if profile_id == CPR_PROFILE_ID {
                    11
                } else {
                    STORED_LOG_ARG0_OFFSET
                },
            ),
            arg1: read_u16_le(
                payload,
                if profile_id == CPR_PROFILE_ID {
                    13
                } else {
                    STORED_LOG_ARG1_OFFSET
                },
            ),
            injection: None,
        })
    }

    pub fn module_label(&self) -> &'static str {
        log_module_label(self.module)
    }

    pub fn event_label(&self) -> &'static str {
        log_event_label(self.code, self.arg0, self.arg1)
    }

    pub fn summary(&self) -> String {
        mcc_history_summary(
            self.code,
            self.flags,
            &self.data[..usize::from(self.data_len)],
        )
    }

    pub fn module_label_for_profile(&self, profile_id: u16) -> &'static str {
        if profile_id == INJECTION_PROFILE_ID {
            ["通道 A", "通道 B", "通道 C", "系统"]
                .get(usize::from(self.module.saturating_sub(1)))
                .copied()
                .unwrap_or("--")
        } else if profile_id == INFUSION_PROFILE_ID {
            match self.module {
                1 => "输液操作",
                2 => "输液报警",
                _ => "输液泵",
            }
        } else {
            self.module_label()
        }
    }

    pub fn event_label_for_profile(&self, profile_id: u16) -> &'static str {
        if profile_id == INJECTION_PROFILE_ID {
            [
                "开机",
                "关机",
                "开始输液",
                "输液暂停",
                "修改输液参数",
                "电池电量偏低",
                "电池耗尽",
                "恢复出厂设置",
                "快排开始",
                "快排停止",
                "手动bolus开始",
                "手动bolus停止",
                "阶段更新",
                "自动bolus开始",
                "自动bolus停止",
                "输液完成",
            ]
            .get(usize::from((self.code & 255).saturating_sub(1)))
            .copied()
            .unwrap_or("--")
        } else if profile_id == INFUSION_PROFILE_ID {
            infusion_log_event_label(self.code)
        } else {
            self.event_label()
        }
    }

    pub fn summary_for_profile(&self, profile_id: u16) -> String {
        if profile_id == INJECTION_PROFILE_ID {
            // Same wording as the clients' `injectionLogSummary`, so keyword
            // filtering matches what the user sees.
            let trigger = ["自动", "手动", "报警"]
                .get(usize::from(self.arg0))
                .copied()
                .unwrap_or("未知原因");
            let mode = INJECTION_MODE_NAMES
                .get(usize::from(self.arg1))
                .copied()
                .unwrap_or("未知模式");
            let mut summary = format!(
                "{}；{}；{}",
                self.event_label_for_profile(profile_id),
                trigger,
                mode
            );
            if let Some(detail) = &self.injection {
                summary.push('；');
                summary.push_str(&detail.summary(self.arg1));
            }
            summary
        } else if profile_id == INFUSION_PROFILE_ID {
            infusion_log_event_summary(self.code, self.arg0, self.arg1)
        } else {
            self.summary()
        }
    }
}

fn infusion_log_event_label(code: u16) -> &'static str {
    match code {
        0x0101 => "开机",
        0x0102 => "关机",
        0x0103 => "开始冲洗",
        0x0104 => "冲洗完成",
        0x0105 => "开始输注",
        0x0106 => "停止输注",
        0x0107 => "开始预充",
        0x0108 => "停止预充",
        0x0109 => "开始 Bolus",
        0x010A => "停止 Bolus",
        0x010B => "静音",
        0x010C => "修改速度",
        0x010D => "开始反抽",
        0x010E => "停止反抽",
        0x0201 => "下气泡报警",
        0x0202 => "泵门开启",
        0x0203 => "下游阻塞",
        0x0204 => "上游阻塞",
        0x0205 => "输液完成",
        0x0206 => "输液速度异常",
        0x0207 => "电池电量耗尽",
        0x0208 => "主从通信异常",
        0x0209 => "上气泡传感器故障",
        0x020A => "上压力传感器故障",
        0x020B => "温度过高",
        0x020C => "系统故障",
        0x020D => "泵故障",
        0x020E => "上气泡报警",
        0x020F => "下气泡传感器故障",
        0x0210 => "下压力传感器故障",
        0x0211 => "电池电量低",
        0x0212 => "加热器故障",
        0x0213 => "交流电源断开",
        0x0214 => "长时间未操作",
        _ => "输液泵日志",
    }
}

fn infusion_log_event_summary(code: u16, arg0: u16, arg1: u16) -> String {
    let event = infusion_log_event_label(code);
    if matches!(code, 0x0201..=0x0214) {
        return format!("设备报警：{event}");
    }
    let decimal_ml = |value: u16| format!("{}.{:01} mL", value / 10, value % 10);
    match code {
        0x0103 => format!("开始冲洗：速度 {}/h", decimal_ml(arg0)),
        0x0104 => format!("冲洗完成：冲洗量 {}", decimal_ml(arg0)),
        0x0105 => {
            let mode = match arg0 {
                0 => Some("滴数模式"),
                1 => Some("容量模式"),
                2 => Some("体重模式"),
                3 => Some("药物模式"),
                4 => Some("编程模式"),
                5 => Some("时间容量模式"),
                6 => Some("新生儿模式"),
                7 => Some("微量模式"),
                _ => None,
            };
            mode.map_or_else(
                || "开始输注".to_string(),
                |mode| format!("开始输注：{mode}"),
            )
        }
        0x0106 => format!("停止输注：累计输注 {}", decimal_ml(arg0)),
        0x0107 => format!("开始预充：速度 {}/h", decimal_ml(arg0)),
        0x0109 if arg1 > 0 => format!(
            "开始 Bolus：速度 {}/h，单次剂量 {} mL",
            decimal_ml(arg0),
            arg1
        ),
        0x0109 => format!("开始 Bolus：速度 {}/h", decimal_ml(arg0)),
        0x010C => format!("修改速度：{}/h", decimal_ml(arg0)),
        0x010D => format!("开始反抽：速度 {}/h", decimal_ml(arg0)),
        0x010E => format!("停止反抽：反抽量 {}", decimal_ml(arg0)),
        _ => format!("输液泵操作：{event}"),
    }
}

fn active_alarm_name(id: u8) -> &'static str {
    match id {
        1 => "位置传感器异常",
        2 => "位置传感器 A 异常",
        3 => "位置传感器 B 异常",
        4 => "电机故障",
        5 => "低电量警告",
        6 => "无线连接失败",
        7 => "电池耗尽",
        8 => "呼末 CO₂ 模组未连接",
        9 => "按压异常",
        10 => "通气异常",
        11 => "电池通信异常",
        12 => "系统错误：主从 SPI 通信异常",
        _ => "设备报警",
    }
}

fn mcc_history_details_valid(code: u16, flags: u16, p: &[u8]) -> bool {
    if flags & 0x8000 != 0 {
        return p.len() == 12 && matches!(code, 0x0101 | 0x0105..=0x0107);
    }
    match code {
        0x060b => {
            flags == 0
                && (optical_alarm_snapshot_valid(p) || (p.len() == 1 && (4..=12).contains(&p[0])))
        }
        0x0708 => p.len() == 2 && p[0] <= 1,
        0x0709 | 0x070a => p.is_empty(),
        0x0403 => p.len() == 4 && p[0] <= 1 && p[1] <= 1,
        0x0104 | 0x0105 => false,
        0x0103 | 0x0301 => p.len() == 8,
        0x0203 | 0x0501 => p.len() == 10,
        0x0303 => p.len() == 8 && p[6] <= 2,
        0x0606 => p.len() == 8 && p[0] == 2 && (1..=8).contains(&p[1]),
        0x060a => p.len() == 4 || (p.len() == 20 && p[0] == 6 && p[1] == 10),
        0x0703 => p.len() == 6,
        0x0704 | 0x0705 | 0x0609 => p.len() == 1,
        _ => true,
    }
}

fn mcc_history_summary(code: u16, flags: u16, p: &[u8]) -> String {
    let modes = [
        "15:2",
        "30:2",
        "50:2",
        "CCV",
        "连续按压",
        "未知模式",
        "儿童",
    ];
    let faults = [
        "按压故障停机",
        "传感器故障",
        "传感器失联",
        "下压深度异常",
        "下压无进展",
        "回弹超时",
        "归位命令超时",
        "归位传感器故障",
        "归位运动超时",
        "停止超时",
        "启动命令超时",
        "连续无效按压",
        "电机失联",
        "启动位置不满足",
        "电机反向异常",
        "运动安全越界",
    ];
    let mode = |v: u8| *modes.get(usize::from(v)).unwrap_or(&"未知模式");
    let fault = |v: u16| *faults.get(usize::from(v)).unwrap_or(&"按压故障停机");
    if flags & 0x8000 != 0 && p.len() == 12 {
        let seconds = read_u32_le(p, 6);
        let duration = format!(
            "{:02}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        );
        return match code {
            0x0101 => format!("{} {}", fault(read_u16_le(p, 10)), duration),
            0x0106 => format!("通气中止 {duration}"),
            0x0105 | 0x0107 => {
                let event = if code == 0x0105 {
                    "按压启动"
                } else {
                    "按压停止"
                };
                let mut text = format!(
                    "{} {} {} {}.{} {}",
                    event,
                    mode(p[0]),
                    read_u16_le(p, 2),
                    p[1] / 10,
                    p[1] % 10,
                    read_u16_le(p, 4)
                );
                if code == 0x0107 {
                    text.push(' ');
                    text.push_str(&duration);
                }
                text
            }
            _ => "记录损坏".into(),
        };
    }
    match code {
        0x0606 if p.len() == 8 && p[0] == 2 => {
            let before = read_u16_le(p, 2);
            let after = read_u16_le(p, 4);
            match p[1] {
                1 => format!("模式修改 {}->{}", mode(before as u8), mode(after as u8)),
                3 => format!(
                    "深度修改 {}.{}->{}.{}",
                    before / 10,
                    before % 10,
                    after / 10,
                    after % 10
                ),
                2 | 4 | 5 | 6 => {
                    let name = match p[1] {
                        2 => "频率修改",
                        4 => "潮气量修改",
                        5 => "音量修改",
                        _ => "亮度修改",
                    };
                    format!("{name} {before}->{after}")
                }
                7 => "恢复出厂设置完成".into(),
                8 => "时间修改".into(),
                _ => "记录损坏".into(),
            }
        }
        0x060a if p.len() >= 4 => {
            let names = [
                "外设",
                "RTC",
                "日志Flash",
                "操作屏",
                "按压电机",
                "通气风扇",
                "气道阀",
                "光耦A",
                "光耦B",
                "LED板A",
                "LED板B",
                "电量计",
                "从控板",
                "CO2",
                "Wi-Fi",
                "蓝牙",
                "PO50B",
                "蜂鸣器",
                "手柄",
                "开关键",
                "ADC监测",
            ];
            let states = [
                "状态未知",
                "初始化完成",
                "已连接",
                "连接中断",
                "已开启",
                "已关闭",
                "已连接",
                "已断开",
                "已启动",
                "已停止",
                "故障",
                "恢复连接",
            ];
            format!(
                "{}{}",
                names.get(usize::from(p[0])).unwrap_or(&"外设"),
                states.get(usize::from(p[1])).unwrap_or(&"状态未知")
            )
        }
        0x0501 if p.len() == 10 => {
            let names = ["无线", "Wi-Fi", "蓝牙", "PO50B"];
            format!(
                "{}{}",
                names.get(usize::from(p[0])).unwrap_or(&"无线"),
                if p[3] != 0 {
                    "已连接"
                } else if p[2] != 0 {
                    "已断开"
                } else {
                    "已关闭"
                }
            )
        }
        0x0203 if p.len() == 10 => format!(
            "通气完成 {} {} {}",
            read_u16_le(p, 0),
            read_u16_le(p, 2),
            read_u16_le(p, 8)
        ),
        0x0103 if p.len() == 8 => format!(
            "按压参数 {} {}.{}",
            u16::from(p[3]) | (u16::from(p[5]) << 8),
            p[1] / 10,
            p[1] % 10
        ),
        0x0101 if p.len() == 8 => format!(
            "{}{}",
            if p[0] == 255 { "启动被拒绝 " } else { "" },
            fault(read_u16_le(p, 6))
        ),
        0x0301 if p.len() == 8 => format!("电量不足 {}", p[1]),
        0x0303 if p.len() == 8 => {
            let name = match p[6] {
                0 => "停止充电",
                1 => "开始充电",
                2 => "充电完成",
                _ => return "记录损坏".into(),
            };
            if p[7] & 1 != 0 {
                format!("{} {}", name, p[1])
            } else {
                name.into()
            }
        }
        0x0701 if !p.is_empty() => if p[0] != 0 {
            "手柄已插入"
        } else {
            "手柄已拔出"
        }
        .into(),
        0x0702 if !p.is_empty() => if p[0] != 0 {
            "手柄供电开启"
        } else {
            "手柄供电关闭"
        }
        .into(),
        0x0703 if p.len() == 6 => format!(
            "手柄参数 {} {} {}.{} {}",
            mode(p[0]),
            read_u16_le(p, 4),
            p[1] / 10,
            p[1] % 10,
            read_u16_le(p, 2)
        ),
        0x0704 | 0x0705 if p.len() == 1 => format!(
            "{}{}",
            if code == 0x0704 {
                "手柄启动"
            } else {
                "手柄停止"
            },
            if p[0] == 0 {
                "请求已受理"
            } else {
                "请求被拒绝"
            }
        ),
        0x0609 if p.len() == 1 => if p[0] == 1 {
            "用户关机"
        } else {
            "关机取消"
        }
        .into(),
        0x060b if p.len() == 20 => optical_alarm_snapshot_summary(p),
        0x060b if p.len() == 1 => active_alarm_name(p[0]).into(),
        0x0403 if p.len() == 4 => co2_state_summary(read_u16_le(p, 0), read_u16_le(p, 2)),
        0x0708 if p.len() == 2 => if p[0] == 1 {
            "手柄供电开启失败"
        } else {
            "手柄供电关闭失败"
        }
        .into(),
        0x0707 if p.len() == 1 && p[0] == 1 => "手柄连接建立失败".into(),
        0x0707 if p.len() == 1 && p[0] == 2 => "手柄接收溢出".into(),
        0x0602 => "设备开机".into(),
        0x0601 => "开机初始化完成".into(),
        0x0109 => "按压头归位完成".into(),
        0x0603 => log_event_label(
            code,
            if p.len() >= 2 { read_u16_le(p, 0) } else { 0 },
            if p.len() >= 3 { u16::from(p[2]) } else { 0 },
        )
        .into(),
        _ => log_event_label(code, 0, 0).into(),
    }
}

// Optical alarm history is a 20-byte trigger snapshot; u16 fields are LE.
fn optical_alarm_u16(p: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([p[offset], p[offset + 1]])
}

fn optical_alarm_channel_reason(status: u8, depth: u8) -> u8 {
    match status {
        4 => 3,
        1 if depth > 72 => 4,
        1 | 2 => 0,
        _ => 5,
    }
}

fn optical_alarm_live_valid(arg0: u16, detail: u16) -> bool {
    let id = arg0 & 0xff;
    let reason = arg0 >> 8;
    let mask = detail & 3;
    let measured = detail >> 2;
    if !(1..=3).contains(&id) || reason > 7 {
        return false;
    }
    match reason {
        0 => detail == 0,
        1 => {
            mask == if id == 1 {
                3
            } else if id == 2 {
                1
            } else {
                2
            }
        }
        2 => {
            id == 1
                && (detail & 0xff) <= 72
                && (detail >> 8) <= 72
                && (detail & 0xff).abs_diff(detail >> 8) > 2
        }
        3..=5 => id == 1 && mask != 0 && measured >= 5 && measured <= 255,
        6 => id == 1 && mask != 0 && measured >= 10 && measured <= 255,
        7 => id == 1 && mask == 3 && measured >= 5 && measured <= 255,
        _ => false,
    }
}

fn optical_alarm_snapshot_valid(p: &[u8]) -> bool {
    if p.len() != 20
        || p[4] > 3
        || p[5] > 3
        || p[17] > 3
        || p[4] & !p[5] != 0
        || !optical_alarm_live_valid(optical_alarm_u16(p, 0), optical_alarm_u16(p, 2))
    {
        return false;
    }
    let mask = p[17];
    let detail = optical_alarm_u16(p, 2);
    let limit = optical_alarm_u16(p, 18);
    if p[1] == 0 {
        return mask == 0 && limit == 0;
    }
    if p[1] == 1 {
        return limit == 20 && detail & 3 == u16::from(mask) && p[4] & mask == 0;
    }
    if p[1] == 2 {
        return mask == 3
            && p[4] == 3
            && p[8] == 1
            && p[9] == 1
            && p[6] <= 72
            && p[7] <= 72
            && p[6].abs_diff(p[7]) > 2
            && limit == 2
            && detail == (u16::from(p[6]) | (u16::from(p[7]) << 8));
    }
    if detail & 3 != u16::from(mask) || p[4] & mask != mask {
        return false;
    }
    if p[1] == 6 {
        return limit == 10
            && p[16] >= 10
            && detail >> 2 == u16::from(p[16])
            && mask == p[4]
            && (0..2).all(|ch| p[4] & (1 << ch) == 0 || p[8 + ch] == 2);
    }
    if limit != 5 {
        return false;
    }
    let mut measured = 0;
    let mut reason = 0;
    for ch in 0..2 {
        if mask & (1 << ch) == 0 {
            continue;
        }
        let candidate = optical_alarm_channel_reason(p[8 + ch], p[6 + ch]);
        if candidate == 0 || p[14 + ch] < 5 {
            return false;
        }
        measured = measured.max(p[14 + ch]);
        reason = if reason == 0 || reason == candidate {
            candidate
        } else {
            7
        };
    }
    p[1] == reason && detail >> 2 == u16::from(measured)
}

fn optical_alarm_channel(mask: u16) -> &'static str {
    match mask {
        1 => "A路",
        2 => "B路",
        _ => "A/B路",
    }
}

fn optical_alarm_live_summary(arg0: u16, detail: u16) -> String {
    if !optical_alarm_live_valid(arg0, detail) {
        return "光耦报警原因数据无效".into();
    }
    let reason = arg0 >> 8;
    let channel = optical_alarm_channel(detail & 3);
    let measured = detail >> 2;
    let prefix = if arg0 & 0xff == 1 {
        "光耦故障"
    } else {
        "光耦警告"
    };
    match reason {
        0 => format!("{prefix}：报警已触发，触发诊断未保留"),
        1 if measured == 0 => format!("{prefix}：{channel}通信离线，接收超时门限20 ms"),
        1 => format!(
            "{prefix}：{channel}通信离线，{}{} ms未收到通过校验的数据帧（门限20 ms）",
            if measured == 16383 { "至少" } else { "已" },
            measured
        ),
        2 => format!(
            "{prefix}：A={} mm，B={} mm，偏差{} mm，超过2 mm",
            detail & 0xff,
            detail >> 8,
            (detail & 0xff).abs_diff(detail >> 8)
        ),
        _ => {
            let label = match reason {
                3 => "位型错误",
                4 => "有效状态深度超出0～72 mm",
                5 => "未知或组合采样状态",
                6 => "无有效遮挡",
                _ => "多种采样异常",
            };
            let limit = if reason == 6 { 10 } else { 5 };
            format!("{prefix}：{channel}{label}，连续{measured}次检查（门限{limit}次）")
        }
    }
}

fn optical_alarm_snapshot_summary(p: &[u8]) -> String {
    if !optical_alarm_snapshot_valid(p) {
        return "光耦报警原因数据无效".into();
    }
    let mut text = optical_alarm_live_summary(optical_alarm_u16(p, 0), optical_alarm_u16(p, 2));
    for ch in 0..2 {
        let name = if ch == 0 { "A" } else { "B" };
        if p[5] & (1 << ch) == 0 {
            text.push_str(&format!("；{name}[未收到数据]"));
            continue;
        }
        let online = p[4] & (1 << ch) != 0;
        let status = match p[8 + ch] {
            1 if p[6 + ch] <= 72 => "有效".into(),
            1 => "深度超量程".into(),
            2 => "无有效遮挡".into(),
            4 => "位型错误".into(),
            other => format!("未知或组合状态0x{other:02X}"),
        };
        let depth = if online && p[8 + ch] == 1 && p[6 + ch] <= 72 {
            format!("深度{} mm", p[6 + ch])
        } else {
            format!("深度不可用（缓存{} mm）", p[6 + ch])
        };
        let age = optical_alarm_u16(p, 10 + 2 * ch);
        text.push_str(&format!(
            "；{name}[{}，{status}，{depth}，帧龄{}{age} ms，异常{}次检查]",
            if online { "在线" } else { "离线" },
            if age == u16::MAX { "至少" } else { "" },
            p[14 + ch]
        ));
    }
    text
}

fn active_alarm_live_details_valid(arg0: u16, detail: u16) -> bool {
    optical_alarm_live_valid(arg0, detail) || ((4..=12).contains(&arg0) && detail == 0)
}

fn log_event_summary(code: u16, arg0: u16, arg1: u16) -> String {
    let first = (arg0 & 0x00FF) as u8;
    let second = (arg0 >> 8) as u8;
    let third = (arg1 & 0x00FF) as u8;
    let fourth = (arg1 >> 8) as u8;

    match code {
        0x0110 => "按压异常".into(),
        0x0306 => "电池通信异常".into(),
        0x0405 => "通气异常".into(),
        0x060b if arg0 & 0xff <= 3 => optical_alarm_live_summary(arg0, arg1),
        0x060b => active_alarm_name(arg0 as u8).into(),
        0x0708 => "手柄供电控制失败".into(),
        0x0709 => "手柄供电控制恢复".into(),
        0x070a => "手柄通信恢复".into(),
        0x010c..=0x010e => optical_alarm_live_summary(arg0, arg1),
        0x010f => "电机故障".into(),
        0x0304 => "低电量警告".into(),
        0x0305 => "电池耗尽".into(),
        0x0404 => "呼末 CO₂ 模组未连接".into(),
        0x0503 => "无线连接失败".into(),

        0x0101 => press_fault_summary(first, second, third, fourth),
        0x0102 => format!(
            "按压参数异常：目标深度 {} mm，实际深度 {} mm",
            second, third
        ),
        0x0103 => format!("按压深度已由 {} mm 调整为 {} mm", second, third),
        0x0104 => format!(
            "本次按压：目标 {} mm，实际 {} mm；目标频率 {} bpm，实际 {} bpm",
            first, second, third, fourth
        ),
        0x0105 => "工作模式已切换".into(),
        0x0106 => "按压与通气的联动状态发生变化".into(),
        0x0107 => "按压已停止".into(),
        0x0108 => "光耦传感器通信已恢复".into(),
        0x0109 => "按压归位状态发生变化".into(),
        0x010A if arg1 > 0 => "按压电机通信异常，请检查电机连接和响应".into(),
        0x010A => "按压电机通信正常".into(),
        0x010B => "光耦传感器数据异常，请检查各通道状态".into(),
        0x0201 => "通气机构报告故障，请检查风扇、阀门和连接".into(),
        0x0202 => format!("通气设置已更新，设定潮气量 {} mL", arg0),
        0x0203 => format!("通气输出：设定 {} mL，估算输出 {} mL", arg0, arg1),
        0x0301 => format!("{}号电池剩余电量 {}%", first, second),
        0x0302 => format!("{}号电池连接状态发生变化，剩余电量 {}%", first, second),
        0x0303 => format!("{}号电池充电状态发生变化，剩余电量 {}%", first, second),
        0x0401 => "二氧化碳传感器报告故障".into(),
        0x0402 => "二氧化碳监测收到新数据".into(),
        0x0403 => co2_state_summary(arg0, arg1),
        0x0501 => wireless_state_summary(arg0, arg1),
        0x0502 => wireless_module_fault_summary(arg0),
        0x0601 if arg0 > 0 => format!("系统初始化完成，用时 {} ms", arg0),
        0x0601 => "系统初始化已完成".into(),
        0x0602 => "设备已开机".into(),
        0x0603 => system_hardware_fault_summary(arg0, arg1),
        0x0604 if arg1 > 0 => {
            format!("主控与从控通信已建立，自检用时 {} ms", arg1)
        }
        0x0604 => "主控与从控通信已建立".into(),
        0x0605 => "系统错误：主从 SPI 通信异常，请检查连接".into(),
        0x0606 => "操作员执行了一项设备操作".into(),
        0x0607 => log_storage_fault_summary(arg0, arg1),
        0x0608 => "操作界面执行失败，请重试或检查屏幕连接".into(),
        0x0609 if arg0 == 2 => "安全关机因日志保存失败而取消，设备继续运行".into(),
        0x0609 => "设备已确认安全关机，正在保存日志并关闭外设".into(),
        0x060A => peripheral_state_summary(arg0, arg1),
        0x0701 if first == 0 => "手柄已拔出".into(),
        0x0701 => "手柄已接入".into(),
        0x0702 if first == 0 => "手柄电源已关闭".into(),
        0x0702 => "手柄电源已开启".into(),
        0x0703 => format!("手柄已更新设置，频率 {} bpm", arg1),
        0x0704 => "已收到手柄启动操作".into(),
        0x0705 => "已收到手柄停止操作".into(),
        0x0706 => "已收到手柄关机操作".into(),
        0x0707 => "手柄通信异常，请检查连接".into(),
        _ => unreachable!("日志事件在解码时已经过目录校验"),
    }
}

fn press_fault_summary(
    marker_or_mode: u8,
    reason_or_depth: u8,
    target_or_actual: u8,
    actual: u8,
) -> String {
    if marker_or_mode != 0xFF {
        return format!(
            "按压机构异常：目标深度 {} mm，实际深度 {} mm",
            reason_or_depth, target_or_actual
        );
    }

    match reason_or_depth {
        1 => "启动被拒绝：光耦传感器故障，电机未启动".into(),
        2 => "启动被拒绝：光耦传感器离线，电机未启动".into(),
        12 => "启动被拒绝：按压电机通信异常，电机未启动".into(),
        13 => format!(
            "启动被拒绝：初始位置不安全（当前 {} mm），电机未启动",
            actual
        ),
        _ => "启动被拒绝，电机未启动".into(),
    }
}

fn wireless_module_fault_summary(arg0: u16) -> String {
    let target_mask = arg0 as u8;
    let failures = (arg0 >> 8) as u8;
    let targets = [(0x01, "Wi-Fi"), (0x02, "桌面蓝牙"), (0x04, "PO50B")]
        .into_iter()
        .filter_map(|(mask, label)| (target_mask & mask != 0).then_some(label))
        .collect::<Vec<_>>();
    let target_text = if targets.is_empty() {
        "共享无线模组".to_string()
    } else {
        targets.join("、")
    };
    format!("{target_text}连续 {failures} 次启动失败，设备已断电并停止自动重试")
}

fn co2_state_summary(arg0: u16, arg1: u16) -> String {
    let online = arg0 & 0x00FF != 0;
    let known = arg0 & 0xFF00 != 0;

    if arg1 != 0 {
        let reason = co2_error_reason(arg1);
        if online {
            format!("二氧化碳传感器在线，但通信数据异常：{reason}")
        } else {
            format!("二氧化碳传感器已离线：{reason}")
        }
    } else if !known {
        "二氧化碳传感器状态尚未确认".into()
    } else if online {
        "二氧化碳传感器已连接".into()
    } else {
        "二氧化碳传感器已离线".into()
    }
}

fn co2_error_reason(code: u16) -> &'static str {
    match code {
        0x0001 => "串口接收失败",
        0x0002 => "串口发送失败",
        0x0004 => "串口帧接收超时",
        0x0008 => "连续 3 秒未收到完整有效数据",
        0x0201 => "通信缓冲区不足",
        0x0202 => "数据帧长度异常",
        0x0203 => "数据帧校验失败",
        0x0204 => "参数编号异常",
        0x0205 => "收到未知数据帧",
        _ => "未识别的通信异常",
    }
}

fn wireless_state_summary(arg0: u16, arg1: u16) -> String {
    let transport = (arg0 & 0x00FF) as u8;
    let target = arg0 & 0xFF00 != 0;
    let actual = arg1 & 0x00FF != 0;
    let connected = arg1 & 0xFF00 != 0;
    let label = match transport {
        1 => "Wi-Fi",
        2 => "桌面蓝牙",
        3 => "PO50B血氧仪",
        _ => "无线外设",
    };

    if connected {
        format!("{label}已连接")
    } else if actual && transport == 3 {
        format!("{label}已开启，正在等待血氧仪")
    } else if actual {
        format!("{label}已开启，等待连接")
    } else if target {
        format!("{label}正在启动或恢复")
    } else {
        format!("{label}已关闭")
    }
}

fn peripheral_state_summary(arg0: u16, arg1: u16) -> String {
    let id = (arg0 & 0x00FF) as u8;
    let state = (arg0 >> 8) as u8;
    let peripheral = match id {
        1 => "实时时钟",
        2 => "日志 Flash",
        3 => "操作屏",
        4 => "按压电机",
        5 => "通气风扇",
        6 => "气道阀",
        7 => "A路光耦",
        8 => "B路光耦",
        9 => "A路 LED 板",
        10 => "B路 LED 板",
        11 => "电池电量计",
        12 => "从控板",
        13 => "二氧化碳传感器",
        14 => "Wi-Fi",
        15 => "桌面蓝牙",
        16 => "PO50B血氧仪",
        17 => "蜂鸣器",
        18 => "有线手柄",
        19 => "开关机键",
        20 => "模拟量监测",
        _ => "外设",
    };
    let state_text = match state {
        1 => "已初始化",
        2 => "已上线",
        3 => "已离线",
        4 => "已开启",
        5 => "已关闭",
        6 => "已连接",
        7 => "已断开",
        8 => "正在工作",
        9 => "已空闲",
        10 => "发生故障",
        11 => "已恢复",
        _ => "状态异常",
    };

    if state == 10 && arg1 != 0 {
        format!("{peripheral}{state_text}，原因 {arg1}")
    } else {
        format!("{peripheral}{state_text}")
    }
}

fn log_storage_fault_summary(arg0: u16, arg1: u16) -> String {
    if arg0 & 0x0100 == 0 {
        return "日志 Flash 未响应，请检查芯片供电和连接".into();
    }
    match arg1 as i16 {
        -84 => "日志文件系统元数据损坏，已停止持久化并保留现场数据".into(),
        -5 => "日志 Flash 读取失败，请检查芯片连接".into(),
        -22 => "日志文件系统配置不匹配，已停止持久化".into(),
        -12 => "日志文件系统初始化内存不足，已停止持久化".into(),
        _ => "日志文件系统挂载失败，已停止持久化并保留现场数据".into(),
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
        _ => unreachable!("日志模块在解码时已经过目录校验"),
    }
}

fn log_event_label(code: u16, arg0: u16, arg1: u16) -> &'static str {
    match code {
        0x0110 => "按压异常",
        0x0306 => "电池通信异常",
        0x0405 => "通气异常",
        0x060b => active_alarm_name(arg0 as u8),
        0x0708 => "手柄供电控制失败",
        0x0709 => "手柄供电控制恢复",
        0x070a => "手柄通信恢复",
        0x010c => "位置传感器异常",
        0x010d => "位置传感器 A 异常",
        0x010e => "位置传感器 B 异常",
        0x010f => "电机故障",
        0x0304 => "低电量警告",
        0x0305 => "电池耗尽",
        0x0404 => "呼末 CO₂ 模组未连接",
        0x0503 => "无线连接失败",

        0x0101 => "按压硬件故障",
        0x0102 => "按压参数异常",
        0x0103 => "按压参数变更",
        0x0104 => "按压周期记录",
        0x0105 => "按压模式变更",
        0x0106 => "按压通气联动",
        0x0107 => "按压停止",
        0x0108 => "按压传感器就绪",
        0x0109 => "按压归位",
        0x010A => "电机通信",
        0x010B => "按压传感器异常",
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
        0x0502 => "无线模组故障",
        0x0601 => "初始化完成",
        0x0602 => "开机",
        0x0603 => system_hardware_fault_event_label(arg0, arg1),
        0x0604 => "从控通信就绪",
        0x0605 => "系统错误：主从 SPI 通信异常",
        0x0606 => "用户操作",
        0x0607 => "日志存储故障",
        0x0608 => "操作界面故障",
        0x0609 => "安全关机",
        0x060A => "外设状态",
        0x0701 => "手柄热插拔",
        0x0702 => "手柄电源变更",
        0x0703 => "手柄参数设置",
        0x0704 => "手柄启动",
        0x0705 => "手柄停止",
        0x0706 => "手柄关机",
        0x0707 => "手柄通信异常",
        _ => unreachable!("日志事件在解码时已经过目录校验"),
    }
}

fn system_hardware_fault_event_label(arg0: u16, arg1: u16) -> &'static str {
    match arg0 {
        0xE001 => "系统异常处理故障",
        0xE101 => "处理器不可屏蔽中断",
        0xE102 => "处理器硬故障",
        0xE103 => "处理器内存故障",
        0xE104 => "处理器总线故障",
        0xE105 => "处理器用法故障",
        0xE201 => "任务栈溢出",
        0xE202 => "系统内存不足",
        0xE203 => "系统配置故障",
        0xE204 => "任务看门狗超时",
        _ => match (arg1 & 0x00FF) as u8 {
            1 => "按压电机自检故障",
            2 => "光耦传感器自检故障",
            3 => "LED板自检故障",
            4 => "通气风扇自检故障",
            5 => "从控板通信自检故障",
            _ => "系统硬件故障",
        },
    }
}

fn system_hardware_fault_summary(arg0: u16, arg1: u16) -> String {
    match arg0 {
        0xE001 => "系统进入异常处理并复位".into(),
        0xE101 => "处理器发生不可屏蔽中断并复位".into(),
        0xE102 => "处理器发生硬故障并复位".into(),
        0xE103 => "处理器发生内存管理故障并复位".into(),
        0xE104 => "处理器发生总线故障并复位".into(),
        0xE105 => "处理器发生用法故障并复位".into(),
        0xE201 => "FreeRTOS 任务栈溢出，系统已复位".into(),
        0xE202 => "FreeRTOS 动态内存分配失败，系统已复位".into(),
        0xE203 => "系统配置断言失败，系统已复位".into(),
        0xE204 => watchdog_timeout_summary(arg1),
        _ => match (arg1 & 0x00FF) as u8 {
            1 => "按压电机自检失败，请检查电机供电和通信连接".into(),
            2 => "光耦传感器自检失败，请检查传感器板供电和通信连接".into(),
            3 => "LED板自检失败，请检查LED板供电和通信连接".into(),
            4 => "通气风扇自检失败，请检查风扇供电和控制连接".into(),
            5 => "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接".into(),
            _ => "系统硬件故障，记录未包含具体外设归因".into(),
        },
    }
}

fn watchdog_timeout_summary(task_mask: u16) -> String {
    const TASKS: &[(u16, &str)] = &[
        (1 << 0, "按压控制"),
        (1 << 1, "光耦采集"),
        (1 << 2, "操作界面"),
        (1 << 3, "电池管理"),
        (1 << 4, "从控通信"),
        (1 << 5, "日志存储"),
        (1 << 6, "调试通信"),
    ];
    let tasks = TASKS
        .iter()
        .filter_map(|(bit, label)| (task_mask & bit != 0).then_some(*label))
        .collect::<Vec<_>>();
    if tasks.is_empty() {
        "系统因任务看门狗超时复位，未记录超时任务".into()
    } else {
        format!("系统因任务看门狗超时复位，超时任务：{}", tasks.join("、"))
    }
}

fn fixed_x10_if_valid(value: u16, flags: u8, valid_bit: u8) -> Option<f32> {
    value_if_valid(value, flags, valid_bit).map(|value| value as f32 / 10.0)
}

fn value_if_valid(value: u16, flags: u8, valid_bit: u8) -> Option<u16> {
    if flags & (1u8 << valid_bit) == 0 {
        None
    } else {
        Some(value)
    }
}

fn u8_if_valid(value: u8, flags: u8, valid_bit: u8) -> Option<u8> {
    (flags & (1u8 << valid_bit) != 0).then_some(value)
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
    fn injection_pages_match_screen_order_even_across_rtc_rollback() {
        let dates = [20260912, 20260910, 20260912, 0];
        let indices: Vec<_> = (0..4).map(|offset| stored_log_index(4, offset)).collect();
        assert_eq!(indices, [3, 2, 1, 0]);
        assert_eq!(
            indices
                .iter()
                .map(|&i| dates[i as usize])
                .collect::<Vec<_>>(),
            [0, 20260912, 20260910, 20260912]
        );
        assert_eq!(stored_log_index(40000, 39999), 0);
        assert_eq!(stored_log_index(4, 0), 3);
    }

    #[test]
    fn injection_history_has_a_separate_catalog() {
        let mut payload = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        payload[..16].copy_from_slice(&[192, 168, 0, 0, 0, 3, 3, 3, 1, 0, 4, 0, 47, 40, 53, 1]);
        let log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.timestamp_sec, 43200);
        assert_eq!(log.date_yyyymmdd, Some(20260911));
        for len in [12, 16] {
            assert!(
                StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload[..len])
                    .is_err()
            );
        }
        assert!(StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_err());
        assert_eq!(log.module_label_for_profile(INJECTION_PROFILE_ID), "通道 C");
        assert_eq!(
            log.event_label_for_profile(INJECTION_PROFILE_ID),
            "开始输液"
        );
        for (offset, value) in [(5, 5), (6, 17), (8, 3), (10, 8)] {
            let mut invalid = payload;
            invalid[offset] = value;
            assert!(StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &invalid).is_err());
        }
    }

    #[test]
    fn injection_history_accepts_unknown_time_but_rejects_other_out_of_range_times() {
        let mut payload = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        payload[..16].copy_from_slice(&[255, 255, 255, 255, 0, 3, 3, 3, 1, 0, 4, 0, 0, 0, 0, 0]);
        let log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.timestamp_sec, u32::MAX);
        assert_eq!(log.date_yyyymmdd, Some(0));
        assert_eq!(
            log.event_label_for_profile(INJECTION_PROFILE_ID),
            "开始输液"
        );
        for time in [0_u32, 86399, 86400, u32::MAX - 1] {
            payload[..4].copy_from_slice(&time.to_le_bytes());
            assert_eq!(
                StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &payload).is_ok(),
                time < 86400
            );
        }
    }

    #[test]
    fn injection_history_summary_includes_record_details() {
        let mut stored = [0u8; INJECTION_STORED_LOG_PAYLOAD_LEN];
        // Channel C, start injection, manual trigger, weight mode.
        stored[..12].copy_from_slice(&[192, 168, 0, 0, 0, 3, 3, 3, 1, 0, 4, 0]);
        for (offset, value) in [(16, 1234_u32), (20, 5000), (24, 120), (28, 99)] {
            stored[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
        }
        let mut detail = [0u8; INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN];
        detail[..6].copy_from_slice(&[6, 6, 12, 1, 12, 7]);
        detail[6..13].copy_from_slice("平安X".as_bytes());
        let mut log = StoredLogPayload::decode_for_profile(INJECTION_PROFILE_ID, &stored).unwrap();
        assert_eq!(
            log.summary_for_profile(INJECTION_PROFILE_ID),
            "开始输液；手动；体重模式"
        );
        log.injection = Some(InjectionLogDetail::decode(&stored, &detail).unwrap());
        assert_eq!(
            log.summary_for_profile(INJECTION_PROFILE_ID),
            "开始输液；手动；体重模式；速度 12.34 mL/h；待入量 50.00 mL；已入量 1.20 mL；\
             剂量 0.99 mg/kg/min；压力等级 80 kPa；注射器 平安X 50 mL"
        );
        // Stages only apply to program mode; dose only to drug and weight modes.
        let program = log.injection.unwrap().summary(5);
        assert!(program.ends_with("注射器 平安X 50 mL；阶段 2/12") && !program.contains("剂量"));
        detail[5] = 27;
        assert!(InjectionLogDetail::decode(&stored, &detail).is_err());
        detail[5] = 2;
        detail[6..8].copy_from_slice(&[0xE5, 0xB9]);
        assert!(InjectionLogDetail::decode(&stored, &detail).is_err());
        assert!(InjectionLogDetail::decode(&stored[..16], &[0; 32]).is_err());
        // Unknown size, pressure and unit are omitted rather than invented.
        let unknown = InjectionLogDetail::new([0; 4], [7, 21, 55, 0, 0], "").summary(3);
        assert_eq!(
            unknown,
            "速度 0.00 mL/h；待入量 0.00 mL；已入量 0.00 mL；剂量 0.00"
        );
        let long = InjectionLogDetail::new([0; 4], [0; 5], &"平".repeat(10));
        assert_eq!(long.brand(), "平".repeat(8));
    }

    #[test]
    fn injection_profile_round_trips_three_channel_sample() {
        let mut payload = [0u8; 32];
        payload[..4].copy_from_slice(&[1, 0, 2, 7]);
        let frame =
            CprFrame::new_for_profile(INJECTION_PROFILE_ID, FrameType::StreamSample, 9, &payload)
                .unwrap();
        assert_eq!(decode_frame(&frame.encode()).unwrap(), frame);
    }

    #[test]
    fn hello_frame_is_valid_and_short() {
        let frame = CprFrame::new(FrameType::Hello, 7, &[]).unwrap();
        let encoded = frame.encode();
        assert_eq!(&encoded[..2], &MAGIC);
        assert_eq!(encoded.len(), MIN_FRAME_LEN);
        assert_eq!(decode_frame(&encoded).unwrap(), frame);
    }

    #[test]
    fn frame_accessors_expose_validated_contents() {
        let payload = [0x10, 0x20, 0x30];
        let frame = CprFrame::new(FrameType::Ack, 9, &payload).unwrap();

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
        let frame = CprFrame::new(FrameType::Hello, 7, &[]).unwrap();
        let encoded = frame.encode();

        assert_eq!(
            &encoded[..10],
            &[0xAA, 0x56, 0x01, 0x00, 0x01, 0x00, 0x01, 0x07, 0, 0]
        );
        assert_eq!(decode_frame(&encoded).unwrap(), frame);
    }

    #[test]
    fn auth_request_round_trips_six_digit_pairing_pin() {
        let frame = CprFrame::new(FrameType::AuthRequest, 8, b"123456").unwrap();
        let encoded = frame.encode();

        assert_eq!(decode_frame(&encoded).unwrap(), frame);
        assert_eq!(frame.payload(), b"123456");
    }

    #[test]
    fn setup_onboarding_frame_numbers_match_the_protocol_plan() {
        assert_eq!(
            [
                FrameType::SetupAuthBegin as u8,
                FrameType::SetupAuthChallenge as u8,
                FrameType::SetupAuthProof as u8,
                FrameType::SetupAuthResult as u8,
                FrameType::WifiProvisionAck as u8,
                FrameType::WifiOnboardingCancel as u8,
            ],
            [0x11, 0x12, 0x13, 0x14, 0x15, 0x16]
        );
    }

    #[test]
    fn setup_auth_challenge_decodes_session_nonce_and_sta_mac() {
        let mut payload = [0; SETUP_AUTH_CHALLENGE_PAYLOAD_LEN];
        payload[..4].copy_from_slice(&0x1234_5678_u32.to_le_bytes());
        payload[4..20].copy_from_slice(&[0xA5; 16]);
        payload[20..26].copy_from_slice(&[0x02, 0x11, 0x22, 0x33, 0x44, 0x55]);

        let challenge = SetupAuthChallengePayload::decode(&payload).unwrap();

        assert_eq!(challenge.session_id, 0x1234_5678);
        assert_eq!(challenge.nonce, [0xA5; 16]);
        assert_eq!(challenge.sta_mac, [0x02, 0x11, 0x22, 0x33, 0x44, 0x55]);
    }

    #[test]
    fn setup_auth_proof_round_trips_all_32_bytes() {
        let proof = core::array::from_fn(|index| index as u8);
        let encoded = setup_auth_proof_frame(0x41, &proof).unwrap().encode();
        let decoded = decode_frame(&encoded).unwrap();

        assert_eq!(decoded.frame_type(), FrameType::SetupAuthProof);
        assert_eq!(decoded.seq(), 0x41);
        assert_eq!(decoded.payload(), proof);
        assert_eq!(encoded.len(), MAX_FRAME_LEN);
    }

    #[test]
    fn wifi_provision_ack_keeps_result_seq_and_session_id() {
        let frame = wifi_provision_ack_frame(0x42, 0x1234_5678).unwrap();

        assert_eq!(frame.frame_type(), FrameType::WifiProvisionAck);
        assert_eq!(frame.seq(), 0x42);
        assert_eq!(frame.payload(), &0x1234_5678_u32.to_le_bytes());
    }

    #[test]
    fn wifi_onboarding_cancel_contains_session_and_reason() {
        let frame = wifi_onboarding_cancel_frame(0x43, 0x1234_5678, 2).unwrap();

        assert_eq!(frame.frame_type(), FrameType::WifiOnboardingCancel);
        assert_eq!(frame.payload(), &[0x78, 0x56, 0x34, 0x12, 2]);
    }

    #[test]
    fn rejects_payload_longer_than_transport_maximum() {
        let err = CprFrame::new(FrameType::StreamSample, 1, &[0; MAX_PAYLOAD_LEN + 1]).unwrap_err();
        assert_eq!(err, ProtocolError::PayloadTooLong);
    }

    #[test]
    fn decodes_status_payload() {
        let payload = [0x01, 0x04, 0x2A, 0x00, 0x00, 0x00, 82, 0x00, 0x00, 0x01];
        let status = StatusPayload::decode(&payload).unwrap();
        assert_eq!(status.state, DeviceRunState::Running);
        assert_eq!(status.mode, CprMode::Cpr30_2);
        assert_eq!(status.runtime_seconds, 42);
        assert_eq!(status.battery_percent, Some(82));
        assert_eq!(status.fault_code, 0);
        assert_eq!(status.charge_state, BatteryChargeState::Charging);
    }

    #[test]
    fn alarm_lifecycle_serializes_with_protocol_names() {
        assert_eq!(
            serde_json::to_string(&AlarmLifecycle::Active).unwrap(),
            "\"active\""
        );
        assert_eq!(
            serde_json::to_string(&AlarmLifecycle::Transient).unwrap(),
            "\"transient\""
        );
    }

    #[test]
    fn decodes_on_demand_battery_payload() {
        let payload = [93, 0x7F, 0x00, 0xD8, 0x0E, 0x88, 0x13];

        let battery = BatteryPayload::decode(&payload).unwrap();

        assert_eq!(battery.state_of_health_percent, Some(93));
        assert_eq!(battery.cycle_count, Some(127));
        assert_eq!(battery.remaining_capacity_mah, Some(3_800));
        assert_eq!(battery.full_charge_capacity_mah, Some(5_000));
    }

    #[test]
    fn battery_payload_preserves_unknown_fields() {
        let battery = BatteryPayload::decode(&[0xFF; BATTERY_PAYLOAD_LEN]).unwrap();

        assert_eq!(
            battery,
            BatteryPayload {
                state_of_health_percent: None,
                cycle_count: None,
                remaining_capacity_mah: None,
                full_charge_capacity_mah: None,
            }
        );
    }

    #[test]
    fn session_closing_reason_is_strict_and_readable() {
        let reason = SessionCloseReason::decode(&[0x03]).unwrap();

        assert_eq!(reason, SessionCloseReason::WifiDisabled);
        assert_eq!(reason.event_reason(), "wifiDisabled");
        assert_eq!(reason.message(), "设备 Wi-Fi 已关闭");
        assert_eq!(
            SessionCloseReason::decode(&[0x05]),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn accepts_only_status_faults_with_facade_adapters() {
        assert_eq!(
            SUPPORTED_STATUS_FAULT_CODES,
            &[
                0x0000, 0x0110, 0x0306, 0x0405, 0x0605, 0x0101, 0x0601, 0x010c, 0x010d, 0x010e,
                0x010f, 0x0304, 0x0305, 0x0404, 0x0503
            ]
        );

        for &fault_code in SUPPORTED_STATUS_FAULT_CODES {
            let mut payload = [0x01, 0x04, 0x2A, 0x00, 0x00, 0x00, 82, 0, 0, 0];
            payload[7..9].copy_from_slice(&fault_code.to_le_bytes());
            payload[0] = if fault_code == 0 { 1 } else { 3 };
            payload[1] = if fault_code == 0 { 4 } else { 0 };
            assert!(StatusPayload::decode(&payload).is_ok());
        }

        let active_without_fault_state = [0x01, 0x00, 0x2A, 0x00, 0x00, 0x00, 82, 0x01, 0x01, 0];
        assert_eq!(
            StatusPayload::decode(&active_without_fault_state),
            Err(ProtocolError::InvalidPayload)
        );
        let fault_state_without_active = [0x03, 0x00, 0x2A, 0x00, 0x00, 0x00, 82, 0x00, 0x00, 0];
        assert_eq!(
            StatusPayload::decode(&fault_state_without_active),
            Err(ProtocolError::InvalidPayload)
        );

        let invalid = [0x01, 0x04, 0x2A, 0x00, 0x00, 0x00, 82, 0x34, 0x12, 0];
        assert_eq!(
            StatusPayload::decode(&invalid),
            Err(ProtocolError::InvalidPayload)
        );

        let invalid_charge = [0x01, 0x04, 0x2A, 0x00, 0x00, 0x00, 82, 0, 0, 3];
        assert_eq!(
            StatusPayload::decode(&invalid_charge),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn detects_crc_mismatch() {
        let frame = CprFrame::new(FrameType::GetStatus, 3, &[]).unwrap();
        let mut encoded = frame.encode();
        let last = encoded.len() - 1;
        encoded[last] ^= 0x80;
        assert_eq!(decode_frame(&encoded).unwrap_err(), ProtocolError::BadCrc);
    }

    #[test]
    fn stream_decoder_reassembles_split_frame() {
        let encoded = CprFrame::new(FrameType::Status, 7, &[0; STATUS_PAYLOAD_LEN])
            .unwrap()
            .encode();
        let mut decoder = CprFrameStreamDecoder::default();

        assert!(decoder.push(&encoded[..5]).is_empty());
        assert_eq!(decoder.push(&encoded[5..]), vec![decode_frame(&encoded)]);
    }

    #[test]
    fn stream_decoder_separates_concatenated_frames() {
        let hello_ack = CprFrame::new(FrameType::HelloAck, 1, &[1, 1, 0, 0, 1])
            .unwrap()
            .encode();
        let status = CprFrame::new(FrameType::Status, 2, &[0; STATUS_PAYLOAD_LEN])
            .unwrap()
            .encode();
        let mut combined = hello_ack.clone();
        combined.extend_from_slice(&status);
        let mut decoder = CprFrameStreamDecoder::default();

        assert_eq!(
            decoder.push(&combined),
            vec![decode_frame(&hello_ack), decode_frame(&status)]
        );
    }

    #[test]
    fn decodes_stream_sample_payload_with_validity_flags() {
        let payload = [
            0x31, 0x01, 0x38, 0x04, 0xF4, 0x01, 123, 0, 18, 0, 98, 0x4B, 0x00, 0x7B,
        ];

        let sample = StreamSamplePayload::decode(&payload).unwrap();

        assert_eq!(sample.depth_mm, Some(30.5));
        assert_eq!(sample.rate_bpm, Some(108.0));
        assert_eq!(sample.tidal_volume_ml, None);
        assert_eq!(sample.etco2_mmhg, Some(12.3));
        assert_eq!(sample.respiration_rate_bpm, Some(18));
        assert_eq!(sample.spo2_percent, Some(98));
        assert_eq!(sample.pulse_rate_bpm, Some(75));
        assert_eq!(sample.flags, 0x7B);
    }

    #[test]
    fn decodes_device_info_with_optional_factory_number() {
        let payload = [
            1, 2, 3, 8, 8, b'T', b'S', b'-', b'3', b'0', b'0', b'3', b'E', b'0', b'1', b'2', b'3',
            b'4', b'5', b'6', b'7',
        ];

        let info = HelloAckPayload::decode(CPR_PROFILE_ID, &payload).unwrap();

        assert_eq!(info.firmware(), "1.2.3");
        assert_eq!(info.model, "TS-3003E");
        assert_eq!(
            info.product_number_value.as_deref(),
            Some("TS-3003E01234567")
        );
        assert_eq!(info.product_number().as_deref(), Some("TS-3003E01234567"));

        let unnumbered = [
            1, 2, 3, 8, 0, b'T', b'S', b'-', b'3', b'0', b'0', b'3', b'E',
        ];
        assert_eq!(
            HelloAckPayload::decode(CPR_PROFILE_ID, &unnumbered)
                .unwrap()
                .product_number_value,
            None
        );
    }

    #[test]
    fn decodes_factory_number_longer_than_sixteen_bytes() {
        // TS-1001AH 前缀 9 字符，完整编号 17 字符，超过旧的 16 字节上限。
        let payload = [
            1, 2, 3, 9, 8, b'T', b'S', b'-', b'1', b'0', b'0', b'1', b'A', b'H', b'2', b'0', b'2',
            b'6', b'0', b'0', b'0', b'1',
        ];

        let info = HelloAckPayload::decode(CPR_PROFILE_ID, &payload).unwrap();

        assert_eq!(info.product_number().as_deref(), Some("TS-1001AH20260001"));
    }

    #[test]
    fn model_survives_unnumbered_hello_and_lengths_are_validated() {
        for model in [
            "TS-3003E",
            "TS-1003A",
            "TS-1003B",
            "TS-1003AH",
            "TS-1003BH",
            "ABCDEFGHIJKLMNOP",
        ] {
            for suffix in ["", "01234567"] {
                let mut payload = vec![1, 2, 3, model.len() as u8, suffix.len() as u8];
                payload.extend_from_slice(model.as_bytes());
                payload.extend_from_slice(suffix.as_bytes());
                let info = HelloAckPayload::decode(INFUSION_PROFILE_ID, &payload).unwrap();
                assert_eq!(info.model, model);
                assert_eq!(
                    info.product_number(),
                    (!suffix.is_empty()).then(|| format!("{model}{suffix}"))
                );
                assert!(
                    HelloAckPayload::decode(INFUSION_PROFILE_ID, &payload[..payload.len() - 1])
                        .is_err()
                );
            }
        }
        for invalid in [
            vec![1, 2, 3, 0, 0],
            vec![1, 2, 3, 1, 1, b'A', b'1'],
            vec![1, 2, 3, 1, 0, 0xFF],
            vec![
                1, 2, 3, 1, 8, b'A', b'0', b'1', b'2', b'3', b'4', b'5', b'6', b'A',
            ],
            vec![1, 2, 3, 0],
        ] {
            assert!(HelloAckPayload::decode(INFUSION_PROFILE_ID, &invalid).is_err());
        }
    }

    #[test]
    fn rejects_model_beyond_protocol_limit() {
        // 型号最多 16 字节。
        let mut payload = vec![1, 2, 3, 17, 0];
        payload.extend(std::iter::repeat_n(b'A', 17));

        assert!(HelloAckPayload::decode(CPR_PROFILE_ID, &payload).is_err());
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
        assert_eq!(log.summary(), "无线外设已连接");

        let fault =
            LogEventPayload::decode(&[0x02, 0x05, 0x02, 0x05, 0x07, 0x03, 0x0A, 0x01]).unwrap();
        assert_eq!(fault.event_label(), "无线模组故障");
        assert_eq!(
            fault.summary(),
            "Wi-Fi、桌面蓝牙、PO50B连续 3 次启动失败，设备已断电并停止自动重试"
        );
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

        let usage = LogModuleUsagePayload::decode(&payload).unwrap();

        assert_eq!(usage.module_records, vec![700, 0, 34, 0, 0, 500, 0]);
        assert!(LogModuleUsagePayload::decode(&payload[..24]).is_err());

        let infusion = &payload[..8];
        assert_eq!(
            LogModuleUsagePayload::decode_for_profile(INFUSION_PROFILE_ID, infusion)
                .unwrap()
                .module_records,
            vec![700, 0]
        );
        assert!(LogModuleUsagePayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_err());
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

    #[test]
    fn mcc_history_preserves_start_stop_and_fault_snapshots() {
        let mut payload = [0u8; 31];
        payload[5] = 1;
        payload[6] = 5;
        payload[7] = 1;
        payload[9] = 0x80;
        payload[10] = 12;
        payload[11..23].copy_from_slice(&[4, 35, 110, 0, 244, 1, 83, 1, 0, 0, 0, 0]);
        let log = StoredLogPayload::decode(&payload).unwrap();
        assert_eq!(log.summary(), "按压启动 连续按压 110 3.5 500");
        payload[6] = 7;
        assert_eq!(
            StoredLogPayload::decode(&payload).unwrap().summary(),
            "按压停止 连续按压 110 3.5 500 00:05:39"
        );
        payload[6] = 1;
        payload[21] = 12;
        assert_eq!(
            StoredLogPayload::decode(&payload).unwrap().summary(),
            "电机失联 00:05:39"
        );
        payload[10] = 11;
        assert!(StoredLogPayload::decode(&payload).is_err());
        assert!(StoredLogPayload::decode(&payload[..12]).is_err());
    }

    #[test]
    fn mcc_history_rejects_missing_typed_details() {
        for (code, length) in [
            (0x0105u16, 12),
            (0x0103, 8),
            (0x0203, 10),
            (0x0301, 8),
            (0x0303, 8),
            (0x0501, 10),
            (0x0606, 8),
            (0x060a, 4),
            (0x0703, 6),
            (0x0704, 1),
            (0x0705, 1),
            (0x0609, 1),
        ] {
            for len in 0..length {
                let mut payload = [0u8; 31];
                payload[5] = (code >> 8) as u8;
                payload[6..8].copy_from_slice(&code.to_le_bytes());
                payload[10] = len;
                assert!(
                    StoredLogPayload::decode(&payload).is_err(),
                    "{code:x} len={len}"
                );
            }
        }
        let mut start = [0u8; 31];
        start[5..11].copy_from_slice(&[1, 5, 1, 0, 0, 12]);
        assert!(
            StoredLogPayload::decode(&start).is_err(),
            "start requires a run snapshot flag"
        );
    }

    #[test]
    fn decodes_stored_log_payload_with_info_level() {
        let mut payload = [0u8; 31];
        payload[..8].copy_from_slice(&[0x80, 0x4F, 0x78, 0x6A, 0, 6, 0x02, 0x06]);
        let log = StoredLogPayload::decode(&payload).unwrap();

        assert_eq!(log.level, StoredLogLevel::Info);
        assert_eq!(log.code, 0x0602);
    }

    #[test]
    fn profile_two_power_on_golden_record_is_valid() {
        let payload = [0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 0, 0];
        let log = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.code, 0x0101);
        assert_eq!(log.event_label_for_profile(INFUSION_PROFILE_ID), "开机");
    }

    #[test]
    fn profile_two_stored_actions_and_alarms_use_infusion_catalog() {
        let mut action = [0u8; STORED_LOG_PAYLOAD_LEN];
        action[STORED_LOG_MODULE_OFFSET] = 1;
        action[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0105u16.to_le_bytes());
        let action = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &action).unwrap();
        assert_eq!(
            action.module_label_for_profile(INFUSION_PROFILE_ID),
            "输液操作"
        );
        assert_eq!(
            action.event_label_for_profile(INFUSION_PROFILE_ID),
            "开始输注"
        );
        assert_eq!(
            action.summary_for_profile(INFUSION_PROFILE_ID),
            "开始输注：滴数模式"
        );

        let mut finish = [0u8; STORED_LOG_PAYLOAD_LEN];
        finish[STORED_LOG_MODULE_OFFSET] = 1;
        finish[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0106u16.to_le_bytes());
        finish[STORED_LOG_ARG0_OFFSET..STORED_LOG_ARG0_OFFSET + 2]
            .copy_from_slice(&123u16.to_le_bytes());
        let finish = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &finish).unwrap();
        assert_eq!(
            finish.summary_for_profile(INFUSION_PROFILE_ID),
            "停止输注：累计输注 12.3 mL"
        );

        let mut alarm = [0u8; STORED_LOG_PAYLOAD_LEN];
        alarm[STORED_LOG_LEVEL_OFFSET] = 2;
        alarm[STORED_LOG_MODULE_OFFSET] = 2;
        alarm[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0210u16.to_le_bytes());
        let alarm = StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &alarm).unwrap();
        assert_eq!(
            alarm.event_label_for_profile(INFUSION_PROFILE_ID),
            "下压力传感器故障"
        );
        assert_eq!(
            alarm.summary_for_profile(INFUSION_PROFILE_ID),
            "设备报警：下压力传感器故障"
        );
    }

    #[test]
    fn profile_two_log_codes_do_not_change_profile_one_semantics() {
        let mut payload = [0u8; STORED_LOG_PAYLOAD_LEN];
        payload[STORED_LOG_MODULE_OFFSET] = 2;
        payload[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0214u16.to_le_bytes());
        assert_eq!(
            StoredLogPayload::decode(&payload),
            Err(ProtocolError::InvalidPayload)
        );
        assert!(StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload).is_ok());

        payload[STORED_LOG_MODULE_OFFSET] = 1;
        payload[STORED_LOG_CODE_OFFSET..STORED_LOG_CODE_OFFSET + 2]
            .copy_from_slice(&0x0103u16.to_le_bytes());
        assert_eq!(
            StoredLogPayload::decode_for_profile(INFUSION_PROFILE_ID, &payload),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn optical_start_reject_and_co2_silence_are_readable() {
        assert_eq!(
            log_event_summary(0x0101, 0x02FF, 0x001E),
            "启动被拒绝：光耦传感器离线，电机未启动"
        );
        assert_eq!(
            log_event_summary(0x0403, 0x0100, 0x0008),
            "二氧化碳传感器已离线：连续 3 秒未收到完整有效数据"
        );
    }

    #[test]
    fn mcc_alarm_codes_share_existing_status_and_log_payloads() {
        for code in [
            0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503,
        ] {
            let status = [3, 0, 0, 0, 0, 0, 82, code as u8, (code >> 8) as u8, 0];
            assert_eq!(StatusPayload::decode(&status).unwrap().fault_code, code);
            let event = [
                2,
                (code >> 8) as u8,
                code as u8,
                (code >> 8) as u8,
                if (0x010c..=0x010e).contains(&code) {
                    (code - 0x010b) as u8
                } else {
                    0
                },
                0,
                0,
                0,
            ];
            assert_eq!(LogEventPayload::decode(&event).unwrap().code, code);
        }
        // MCC alarms add no opcodes; 0x3A/0x3B belong to Profile 3 record details.
        for opcode in 0x3C..=0x3D {
            assert!(FrameType::try_from(opcode).is_err());
        }
        assert_eq!(
            FrameType::try_from(0x3B).unwrap(),
            FrameType::StoredLogDetail
        );
    }

    #[test]
    fn every_supported_event_has_a_human_readable_facade_adapter() {
        assert_eq!(SUPPORTED_LOG_EVENT_CODES.len(), 54);

        for &code in SUPPORTED_LOG_EVENT_CODES {
            let label = log_event_label(code, 0, 0);
            let summary = log_event_summary(code, 0, 0);

            assert!(!label.is_empty(), "event 0x{code:04X} has no label");
            assert!(!summary.is_empty(), "event 0x{code:04X} has no summary");
            for forbidden in [
                "未知事件",
                "未识别",
                "payload",
                "crc",
                "参数0",
                "参数1",
                "0x",
            ] {
                assert!(
                    !label.contains(forbidden) && !summary.contains(forbidden),
                    "event 0x{code:04X} leaked facade token {forbidden}"
                );
            }
        }
    }

    #[test]
    fn log_storage_fault_explains_corrupt_metadata() {
        assert_eq!(
            log_event_summary(0x0607, 0x0102, 0xFFAC),
            "日志文件系统元数据损坏，已停止持久化并保留现场数据"
        );
    }

    #[test]
    fn rejects_live_and_stored_events_without_facade_adapters() {
        let live = [2, 6, 0x99, 0x09, 0, 0, 0, 0];
        let stored = [0, 0, 0, 0, 0, 6, 0x99, 0x09, 0, 0, 0, 0];

        assert_eq!(
            LogEventPayload::decode(&live),
            Err(ProtocolError::InvalidPayload)
        );
        assert_eq!(
            StoredLogPayload::decode(&stored),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn rejects_catalog_events_wrapped_in_the_wrong_module() {
        let live = [2, 6, 0x01, 0x01, 0, 0, 0, 0];
        let stored = [0, 0, 0, 0, 2, 6, 0x01, 0x01, 0, 0, 0, 0];

        assert_eq!(
            LogEventPayload::decode(&live),
            Err(ProtocolError::InvalidPayload)
        );
        assert_eq!(
            StoredLogPayload::decode(&stored),
            Err(ProtocolError::InvalidPayload)
        );
    }

    #[test]
    fn realtime_logs_accept_only_firmware_warning_and_error_levels() {
        for (level, expected) in [(1, LogLevel::Warn), (2, LogLevel::Error)] {
            let payload = [level, 5, 0x01, 0x05, 0, 0, 0, 0];
            assert_eq!(LogEventPayload::decode(&payload).unwrap().level, expected);
        }
        for level in [0, 3, 4, 255] {
            let payload = [level, 5, 0x01, 0x05, 0, 0, 0, 0];
            assert_eq!(
                LogEventPayload::decode(&payload),
                Err(ProtocolError::InvalidPayload)
            );
        }
    }

    #[test]
    fn system_hardware_fault_identifies_the_failed_peripheral() {
        let payload = [2, 6, 0x03, 0x06, 0x20, 0x03, 0x05, 0x03];
        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.event_label(), "从控板通信自检故障");
        assert_eq!(
            log.summary(),
            "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接"
        );
    }

    #[test]
    fn system_reset_fault_is_not_misidentified_as_a_peripheral() {
        let payload = [2, 6, 0x03, 0x06, 0x04, 0xE2, 0x11, 0x00];
        let log = LogEventPayload::decode(&payload).unwrap();

        assert_eq!(log.event_label(), "任务看门狗超时");
        assert_eq!(
            log.summary(),
            "系统因任务看门狗超时复位，超时任务：按压控制、从控通信"
        );
    }
}

#[cfg(test)]
mod wireless_sync_tests {
    use super::*;
    const GOLDEN: [[u8; 28]; 3] = [
        [
            0, 1, 1, 42, 32, 78, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0,
        ],
        [
            1, 1, 1, 42, 32, 78, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 5, 0, 0, 0, 6, 0, 0, 0,
        ],
        [
            2, 1, 1, 42, 32, 78, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ],
    ];
    #[test]
    fn usage_pages_match_firmware_golden_and_preserve_large_totals() {
        let result = UsageTimePage::decode(&GOLDEN[0], 0)
            .unwrap()
            .combine(
                UsageTimePage::decode(&GOLDEN[1], 1).unwrap(),
                UsageTimePage::decode(&GOLDEN[2], 2).unwrap(),
            )
            .unwrap();
        assert_eq!(result.total_seconds, Some(4_294_967_297));
        assert_eq!(
            result.day_seconds,
            [
                Some(1),
                Some(2),
                Some(3),
                Some(4),
                Some(5),
                Some(6),
                Some(7)
            ]
        );
    }
    #[test]
    fn usage_rejects_snapshot_mixups_and_malformed_pages() {
        let mut second = GOLDEN[1];
        second[3] = 43;
        assert!(
            UsageTimePage::decode(&GOLDEN[0], 0)
                .unwrap()
                .combine(
                    UsageTimePage::decode(&second, 1).unwrap(),
                    UsageTimePage::decode(&GOLDEN[2], 2).unwrap()
                )
                .is_err()
        );
        assert!(UsageTimePage::decode(&GOLDEN[0][..27], 0).is_err());
        assert!(UsageTimePage::decode(&GOLDEN[0], 1).is_err());
        second = GOLDEN[2];
        second[20] = 1;
        assert!(UsageTimePage::decode(&second, 2).is_err());
    }
    #[test]
    fn unknown_usage_is_null_instead_of_a_measured_zero() {
        let mut first = [0u8; 28];
        first[1] = 2;
        let mut second = first;
        second[0] = 1;
        let mut third = first;
        third[0] = 2;
        let result = UsageTimePage::decode(&first, 0)
            .unwrap()
            .combine(
                UsageTimePage::decode(&second, 1).unwrap(),
                UsageTimePage::decode(&third, 2).unwrap(),
            )
            .unwrap();
        assert_eq!(result.total_seconds, None);
        assert_eq!(result.day_seconds, [None; 7]);
    }
    #[test]
    fn all_new_active_alarms_have_status_and_log_adapters() {
        for code in [0x0110u16, 0x0306, 0x0405, 0x0605] {
            let status = [3, 0, 0, 0, 0, 0, 80, code as u8, (code >> 8) as u8, 0];
            assert_eq!(StatusPayload::decode(&status).unwrap().fault_code, code);
            let log = [
                2,
                (code >> 8) as u8,
                code as u8,
                (code >> 8) as u8,
                0,
                0,
                0,
                0,
            ];
            assert!(LogEventPayload::decode(&log).is_ok());
        }
    }
    fn history(code: u16, data: &[u8]) -> [u8; 31] {
        let mut p = [0u8; 31];
        p[4] = 1;
        p[5] = (code >> 8) as u8;
        p[6] = code as u8;
        p[7] = (code >> 8) as u8;
        p[10] = data.len() as u8;
        p[11..11 + data.len()].copy_from_slice(data);
        p
    }
    #[test]
    fn alarm_history_validates_the_episode_and_names_every_alarm() {
        for id in 4..=12 {
            let record = StoredLogPayload::decode(&history(0x060b, &[id])).unwrap();
            assert_eq!(record.summary(), active_alarm_name(id));
        }
        for data in [
            vec![],
            vec![0],
            vec![13],
            vec![1],
            vec![2],
            vec![3],
            vec![1, 2],
        ] {
            assert!(StoredLogPayload::decode(&history(0x060b, &data)).is_err());
        }
        for (code, data) in [(0x0708, vec![1, 1]), (0x0709, vec![]), (0x070a, vec![])] {
            assert!(
                StoredLogPayload::decode(&history(code, &data))
                    .unwrap()
                    .summary()
                    .contains("手柄")
            );
        }
    }
    #[test]
    fn co2_history_preserves_connection_state_and_error_precedence() {
        assert!(
            StoredLogPayload::decode(&history(0x0403, &[1, 1, 0, 0]))
                .unwrap()
                .summary()
                .contains("已连接")
        );
        assert!(
            StoredLogPayload::decode(&history(0x0403, &[0, 0, 0, 0]))
                .unwrap()
                .summary()
                .contains("尚未确认")
        );
        assert!(
            !StoredLogPayload::decode(&history(0x0403, &[0, 0, 1, 0]))
                .unwrap()
                .summary()
                .contains("尚未确认")
        );
    }
    #[test]
    fn airway_fault_history_accepts_the_complete_firmware_snapshot() {
        let mut payload = [0u8; 31];
        payload[4] = 2;
        payload[5] = 6;
        payload[6] = 0x0a;
        payload[7] = 6;
        payload[10] = 20;
        payload[11] = 6;
        payload[12] = 10;
        payload[30] = 0x7f;
        let encoded = CprFrame::new(FrameType::StoredLog, 9, &payload)
            .unwrap()
            .encode();
        assert_eq!(encoded.len(), 43);
        let mut decoder = CprFrameStreamDecoder::default();
        assert!(decoder.push(&encoded[..31]).is_empty());
        assert_eq!(decoder.push(&encoded[31..]), vec![decode_frame(&encoded)]);
        let log = StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).unwrap();
        assert_eq!(log.data_len, 20);
        assert_eq!(log.data[19], 0x7f);
        assert!(log.summary().contains("气道阀"));
        payload[11] = 1;
        assert!(StoredLogPayload::decode_for_profile(CPR_PROFILE_ID, &payload).is_err());
    }
}

#[cfg(test)]
mod optical_alarm_history_tests {
    use super::*;
    fn history(data: &[u8]) -> [u8; 31] {
        let mut p = [0; 31];
        p[4] = 1;
        p[5] = 6;
        p[6..8].copy_from_slice(&0x060bu16.to_le_bytes());
        p[10] = data.len() as u8;
        p[11..11 + data.len()].copy_from_slice(data);
        p
    }
    #[test]
    fn optical_trigger_snapshots_and_live_reasons_match_firmware() {
        let cases: &[(&[u8], &str)] = &[
            (
                &[
                    1, 2, 20, 24, 3, 3, 20, 24, 1, 1, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0,
                ],
                "偏差4 mm",
            ),
            (
                &[
                    2, 1, 81, 0, 2, 3, 20, 20, 1, 1, 20, 0, 0, 0, 0, 0, 0, 1, 20, 0,
                ],
                "A路通信离线",
            ),
            (
                &[
                    3, 1, 82, 0, 1, 3, 20, 20, 1, 1, 0, 0, 20, 0, 0, 0, 0, 2, 20, 0,
                ],
                "B路通信离线",
            ),
            (
                &[
                    1, 3, 21, 0, 3, 3, 60, 20, 4, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "A路位型错误",
            ),
            (
                &[
                    1, 3, 22, 0, 3, 3, 20, 60, 1, 4, 0, 0, 0, 0, 0, 5, 0, 2, 5, 0,
                ],
                "B路位型错误",
            ),
            (
                &[
                    1, 4, 21, 0, 3, 3, 73, 20, 1, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "深度超出0～72 mm",
            ),
            (
                &[
                    1, 5, 21, 0, 3, 3, 30, 20, 8, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0,
                ],
                "未知或组合采样状态",
            ),
            (
                &[
                    1, 6, 43, 0, 3, 3, 20, 20, 2, 2, 0, 0, 0, 0, 0, 0, 10, 3, 10, 0,
                ],
                "无有效遮挡",
            ),
            (
                &[
                    1, 7, 23, 0, 3, 3, 60, 73, 4, 1, 0, 0, 0, 0, 5, 5, 0, 3, 5, 0,
                ],
                "多种采样异常",
            ),
            (
                &[
                    1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 3, 20, 0,
                ],
                "通信离线",
            ),
            (
                &[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                "触发诊断未保留",
            ),
        ];
        for &(data, expected) in cases {
            let stored = StoredLogPayload::decode(&history(data)).unwrap();
            assert!(stored.summary().contains(expected), "{}", stored.summary());
            let frame = [1, 6, 0x0b, 6, data[0], data[1], data[2], data[3]];
            let live = LogEventPayload::decode(&frame).unwrap();
            assert!(live.summary().contains(expected));
            let mut canonical = frame;
            canonical[1] = 1;
            canonical[2] = 0x0b + data[0];
            canonical[3] = 1;
            assert!(
                LogEventPayload::decode(&canonical)
                    .unwrap()
                    .summary()
                    .contains(expected)
            );
            assert_eq!(stored.arg0, live.arg0);
            assert_eq!(stored.arg1, live.arg1);
        }
        let original = cases[0].0;
        for (offset, value) in [(1, 8), (4, 4), (8, 2), (17, 1), (18, 3), (6, 73)] {
            let mut bad = original.to_vec();
            bad[offset] = value;
            assert!(StoredLogPayload::decode(&history(&bad)).is_err());
        }
        for data in [&[1][..], &[2][..], &[3][..], &original[..19]] {
            assert!(StoredLogPayload::decode(&history(data)).is_err());
        }
        assert!(LogEventPayload::decode(&[1, 6, 11, 6, 1, 2, 20, 21]).is_err());
        assert!(LogEventPayload::decode(&[1, 6, 11, 6, 2, 3, 21, 0]).is_err());
    }
}
