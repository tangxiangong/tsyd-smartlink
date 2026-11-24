//! 校验设备配网热点名称，并解析用于配网的产品标识。

use zeroize::Zeroizing;

/// 设备配网热点名称的解析错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidSoftApSsid;

impl std::fmt::Display for InvalidSoftApSsid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("设备配网热点名称格式无效")
    }
}

impl std::error::Error for InvalidSoftApSsid {}

pub struct SoftApIdentity {
    pub product_suffix: String,
    pub ssid: String,
    pub psk: Zeroizing<String>,
}

impl SoftApIdentity {
    pub const SSID_PREFIX: &'static str = "TS-";

    /// Derives the device hotspot passphrase from its pairing PIN.
    pub fn psk_from_pin(pin: &str) -> Zeroizing<String> {
        Zeroizing::new(format!("TSYD{pin}"))
    }

    /// 从设备配网热点名称解析产品标识。
    pub fn from_ssid(ssid: &str) -> Result<Self, InvalidSoftApSsid> {
        let ssid = ssid.trim();
        let identity = ssid.strip_suffix("-SETUP").ok_or(InvalidSoftApSsid)?;
        if ssid.len() > 32
            || !identity.starts_with(Self::SSID_PREFIX)
            || identity.len() <= 3
            || !identity
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        {
            return Err(InvalidSoftApSsid);
        }

        let numbered = identity.len() > 11
            && identity[identity.len() - 8..]
                .bytes()
                .all(|byte| byte.is_ascii_digit());
        let (product_model, product_suffix) = if numbered {
            identity.split_at(identity.len() - 8)
        } else {
            (identity, "")
        };
        if product_model.len() <= 3 {
            return Err(InvalidSoftApSsid);
        }

        let pin = if product_suffix.is_empty() {
            "123456"
        } else {
            &product_suffix[2..]
        };

        Ok(Self {
            product_suffix: product_suffix.to_owned(),
            ssid: ssid.to_owned(),
            psk: Self::psk_from_pin(pin),
        })
    }

    pub fn display_name(&self) -> String {
        self.ssid
            .strip_suffix("-SETUP")
            .unwrap_or(&self.ssid)
            .to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::SoftApIdentity;

    #[test]
    fn identity_is_deterministic_and_rejects_invalid_product_numbers() {
        let first = SoftApIdentity::from_ssid("TS-3003E12345678-SETUP").unwrap();
        let second = SoftApIdentity::from_ssid("TS-3003E12345678-SETUP").unwrap();
        assert_eq!(first.ssid, "TS-3003E12345678-SETUP");
        assert_eq!(first.psk.as_str(), second.psk.as_str());
        assert_eq!(first.psk.as_str(), "TSYD345678");
        assert_eq!(first.psk.len(), 10);
        let unnumbered = SoftApIdentity::from_ssid("TS-5000X-SETUP").unwrap();
        assert_eq!(unnumbered.display_name(), "TS-5000X");
        assert_eq!(unnumbered.psk.as_str(), "TSYD123456");
        assert!(SoftApIdentity::from_ssid("OTHER-SETUP").is_err());
        assert!(SoftApIdentity::from_ssid("TS--SETUP").is_err());
    }
}
