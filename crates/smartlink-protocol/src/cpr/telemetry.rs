//! 校验设备状态、电池、累计使用时长和实时样本。未知值保留为空值。

use super::{ProtocolError, read_u16_le, read_u32_le};

use serde::Serialize;

pub(super) const STATUS_PAYLOAD_LEN: usize = 10;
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn decodes_targets_payload() {
        let payload = [0x90, 0x01, 0x4C, 0x04, 0xF4, 0x01];
        let targets = TargetsPayload::decode(&payload).unwrap();

        assert_eq!(targets.target_depth_mm, Some(40.0));
        assert_eq!(targets.target_rate_bpm, Some(110.0));
        assert_eq!(targets.target_tidal_volume_ml, Some(500));
    }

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
}
