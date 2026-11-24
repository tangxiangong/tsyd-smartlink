//! 管理会话认证、短期配对码和系统凭据的复用规则。

use smartlink_protocol::common::FrameType;
use smartlink_storage::trust;

use super::DesktopBleSession;
use super::session::BleConnectRequest;

const PAIRING_PIN_LEN: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PairingPinSource {
    Provided,
    EncryptedStore,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum BleAuthenticationError {
    InvalidPin,
    Locked,
    PairingRequired,
    InvalidResponse,
    Transport(String),
}

impl BleAuthenticationError {
    pub(super) fn invalidates_stored_pin(&self) -> bool {
        matches!(self, Self::InvalidPin)
    }
}

impl std::fmt::Display for BleAuthenticationError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPin => formatter.write_str("蓝牙配对码错误"),
            Self::Locked => formatter.write_str("蓝牙配对失败次数过多，请 30 秒后重试"),
            Self::PairingRequired => formatter.write_str("设备要求先完成蓝牙配对认证"),
            Self::InvalidResponse => formatter.write_str("设备返回了无效的蓝牙配对结果"),
            Self::Transport(message) => formatter.write_str(message),
        }
    }
}

impl DesktopBleSession {
    pub(super) async fn authenticate(
        &self,
        pairing_pin: &str,
    ) -> Result<(), BleAuthenticationError> {
        let response = self
            .send_frame_with_payload_and_wait(
                FrameType::AuthRequest,
                pairing_pin.as_bytes(),
                &[FrameType::AuthResult],
                0,
            )
            .await
            .map_err(BleAuthenticationError::Transport)?;

        decode_authentication_result(response.payload())
    }
}

fn decode_authentication_result(payload: &[u8]) -> Result<(), BleAuthenticationError> {
    match payload {
        [0] => Ok(()),
        [1] => Err(BleAuthenticationError::InvalidPin),
        [2] => Err(BleAuthenticationError::Locked),
        [3] => Err(BleAuthenticationError::PairingRequired),
        _ => Err(BleAuthenticationError::InvalidResponse),
    }
}

fn validate_pairing_pin(pairing_pin: &str) -> Result<(), String> {
    if pairing_pin.len() == PAIRING_PIN_LEN && pairing_pin.bytes().all(|byte| byte.is_ascii_digit())
    {
        Ok(())
    } else {
        Err("蓝牙密码错误".to_string())
    }
}

pub(super) fn pairing_pin_required(message: impl AsRef<str>) -> String {
    format!("PAIRING_PIN_REQUIRED:{}", message.as_ref())
}

/// 蓝牙可信凭据仅用于允许记住信任状态的遥测连接，Wi-Fi 配网应取得本次操作的配对码。
pub(super) fn may_reuse_stored_trust(
    request: &BleConnectRequest,
    trusted_devices: &[trust::bluetooth::Record],
) -> bool {
    request.remember_trust
        && trusted_devices
            .iter()
            .any(|device| device.trusted && device.peripheral_id == request.peripheral_id)
}

pub(super) async fn resolve_pairing_pin(
    request: &BleConnectRequest,
    is_trusted: bool,
) -> Result<(zeroize::Zeroizing<String>, PairingPinSource), String> {
    if let Some(pairing_pin) = request
        .pairing_pin
        .as_deref()
        .filter(|pairing_pin| !pairing_pin.is_empty())
    {
        validate_pairing_pin(pairing_pin)?;
        return Ok((
            zeroize::Zeroizing::new(pairing_pin.to_owned()),
            PairingPinSource::Provided,
        ));
    }

    if !is_trusted {
        return Err(pairing_pin_required("首次连接需要输入设备 PIN"));
    }

    let pairing_pin = trust::bluetooth::Store::in_app_data()?
        .trusted_pin(&request.peripheral_id)
        .await
        .map_err(|error| {
            pairing_pin_required(format!("无法读取加密凭据，请重新输入 PIN：{error}"))
        })?
        .ok_or_else(|| pairing_pin_required("加密凭据尚未保存，请重新输入 PIN"))?;
    validate_pairing_pin(pairing_pin.as_str())
        .map_err(|error| pairing_pin_required(format!("加密凭据无效，请重新输入 PIN：{error}")))?;
    Ok((pairing_pin, PairingPinSource::EncryptedStore))
}

#[cfg(test)]
mod tests {
    //! 验证配对码格式、凭据复用范围和信任失效条件。

    use futures::executor::block_on;
    use smartlink_storage::trust;

    use super::*;

    #[test]
    fn only_an_explicit_wrong_pin_invalidates_stored_trust() {
        let wrong_pin = decode_authentication_result(&[1]).unwrap_err();
        let locked = decode_authentication_result(&[2]).unwrap_err();
        let pairing_required = decode_authentication_result(&[3]).unwrap_err();
        let invalid_response = decode_authentication_result(&[]).unwrap_err();
        let transport = BleAuthenticationError::Transport("等待蓝牙响应超时".to_string());

        assert!(wrong_pin.invalidates_stored_pin());
        assert!(!locked.invalidates_stored_pin());
        assert!(!pairing_required.invalidates_stored_pin());
        assert!(!invalid_response.invalidates_stored_pin());
        assert!(!transport.invalidates_stored_pin());
    }

    #[test]
    fn pairing_pin_requires_exactly_six_ascii_digits() {
        assert_eq!(validate_pairing_pin("123456"), Ok(()));
        assert!(validate_pairing_pin("12345").is_err());
        assert!(validate_pairing_pin("1234567").is_err());
        assert!(validate_pairing_pin("12345a").is_err());
        assert!(validate_pairing_pin("１２３４５６").is_err());
    }

    #[test]
    fn provided_pairing_pin_is_used_without_credential_store_access() {
        let request = BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: Some("123456".to_string()),
            remember_trust: true,
            telemetry_session: true,
        };

        let (pin, source) = block_on(resolve_pairing_pin(&request, false)).unwrap();

        assert_eq!(pin.as_str(), "123456");
        assert_eq!(source, PairingPinSource::Provided);
    }

    #[test]
    fn missing_pairing_pin_requires_first_time_pairing() {
        let request = BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: None,
            remember_trust: true,
            telemetry_session: true,
        };

        let error = block_on(resolve_pairing_pin(&request, false)).unwrap_err();

        assert!(error.starts_with("PAIRING_PIN_REQUIRED:"));
    }

    fn connect_request(remember_trust: bool) -> BleConnectRequest {
        BleConnectRequest {
            peripheral_id: "device-1".to_string(),
            alias: "急诊室设备".to_string(),
            advertised_name: "TS-3003E".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            pairing_pin: None,
            remember_trust,
            telemetry_session: true,
        }
    }

    fn trusted_record() -> trust::bluetooth::Record {
        trust::bluetooth::Record {
            peripheral_id: "device-1".to_string(),
            advertised_name: "TS-3003E".to_string(),
            alias: "急诊室设备".to_string(),
            last_connected_at: "2026-07-24T12:00:00Z".to_string(),
            trusted: true,
        }
    }

    #[test]
    fn bluetooth_pairing_reuses_the_stored_trusted_credential() {
        assert!(may_reuse_stored_trust(
            &connect_request(true),
            &[trusted_record()]
        ));
    }

    #[test]
    fn wifi_provisioning_never_reuses_the_bluetooth_trusted_credential() {
        assert!(!may_reuse_stored_trust(
            &connect_request(false),
            &[trusted_record()]
        ));
        let error = block_on(resolve_pairing_pin(&connect_request(false), false)).unwrap_err();
        assert!(error.starts_with("PAIRING_PIN_REQUIRED:"));
    }

    #[test]
    fn a_request_without_the_flag_does_not_store_trust() {
        let request: BleConnectRequest = serde_json::from_str(
            r#"{"peripheralId":"device-1","alias":"a","advertisedName":"TS-3003E","lastConnectedAt":"2026-07-24T12:00:00Z"}"#,
        )
        .unwrap();
        assert!(!request.remember_trust);
        assert!(request.telemetry_session);
    }
}
