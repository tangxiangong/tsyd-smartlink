//! 各产品共用的电池详情载荷和充电状态。
use super::{ProtocolError, read_u16_le};
const BATTERY_PERCENT_UNKNOWN: u8 = 255;
const BATTERY_PERCENT_MAX: u8 = 100;
const BATTERY_PAYLOAD_LEN: usize = 7;
const BATTERY_SOH_OFFSET: usize = 0;
const BATTERY_CYCLE_COUNT_OFFSET: usize = 1;
const BATTERY_REMAINING_CAPACITY_OFFSET: usize = 3;
const BATTERY_FULL_CHARGE_CAPACITY_OFFSET: usize = 5;
const OPTIONAL_U16_INVALID: u16 = 0xFFFF;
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

#[cfg(test)]
mod tests {
    use super::*;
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
}
