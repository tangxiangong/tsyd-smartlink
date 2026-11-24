//! 会话握手、工厂编号和关闭通知。
use super::ProtocolError;
const HELLO_ACK_HEADER_LEN: usize = 5;
const HELLO_ACK_MODEL_MAX_LEN: usize = 16;
const HELLO_ACK_SERIAL_SUFFIX_LEN: usize = 8;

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{CPR_PROFILE_ID, INFUSION_PROFILE_ID};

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
}
