use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

const CONTEXT: &[u8] = b"TSYD-HIDDEN-SOFTAP-V1:";
const BASE32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

pub(crate) struct SoftApIdentity {
    pub(crate) product_suffix: String,
    pub(crate) ssid: String,
    pub(crate) psk: Zeroizing<String>,
}

impl SoftApIdentity {
    pub(crate) fn derive(product_suffix: &str) -> Result<Self, ()> {
        let product_suffix = product_suffix.trim();
        if product_suffix.len() != 8 || !product_suffix.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(());
        }

        let mut digest = Sha256::new();
        digest.update(CONTEXT);
        digest.update(product_suffix.as_bytes());
        let mut digest = digest.finalize();
        let mut psk = Zeroizing::new(String::with_capacity(20));
        let mut accumulator = 0u32;
        let mut bits = 0u8;
        let mut input_index = 0usize;
        while psk.len() < 20 {
            while bits < 5 {
                accumulator = (accumulator << 8) | u32::from(digest[input_index]);
                input_index += 1;
                bits += 8;
            }
            bits -= 5;
            psk.push(BASE32[((accumulator >> bits) & 0x1f) as usize] as char);
        }
        digest.zeroize();

        Ok(Self {
            product_suffix: product_suffix.to_owned(),
            ssid: format!("TSYD-{product_suffix}-SETUP"),
            psk,
        })
    }

    pub(crate) fn display_name(&self) -> String {
        format!("TS-3003E{}", self.product_suffix)
    }
}

#[cfg(test)]
mod tests {
    use super::SoftApIdentity;

    #[test]
    fn identity_is_deterministic_and_rejects_invalid_product_numbers() {
        let first = SoftApIdentity::derive("12345678").unwrap();
        let second = SoftApIdentity::derive("12345678").unwrap();
        assert_eq!(first.ssid, "TSYD-12345678-SETUP");
        assert_eq!(first.psk.as_str(), second.psk.as_str());
        assert_eq!(first.psk.as_str(), "H3IPFPQ6ETBZQKMTCPTF");
        assert_eq!(first.psk.len(), 20);
        assert!(SoftApIdentity::derive("1234567").is_err());
        assert!(SoftApIdentity::derive("1234567X").is_err());
    }
}
