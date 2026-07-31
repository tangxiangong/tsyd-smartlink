//! Per-device onboarding code parsing and setup-secret derivations.
//!
//! The secret is operation-local and is never serialized, logged, or stored in
//! trusted-device metadata.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

const SETUP_CODE_PREFIX: &str = "TSYD1";
const STA_MAC_HEX_LEN: usize = 12;
const SECRET_BASE32_LEN: usize = 26;
const CRC_HEX_LEN: usize = 8;
const SECRET_LEN: usize = 16;
const SOFTAP_PSK_LEN: usize = 20;
const SOFTAP_PSK_LABEL: &[u8] = b"TSYD-SOFTAP-PSK-V1";
const SETUP_PROOF_LABEL: &[u8] = b"TSYD-SETUP-V1";
const BASE32_ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SetupCodeError {
    Format,
    Mac,
    Secret,
    Checksum,
}

pub struct SetupCode {
    sta_mac: [u8; 6],
    secret: Zeroizing<[u8; SECRET_LEN]>,
}

impl SetupCode {
    pub fn parse(value: &str) -> Result<Self, SetupCodeError> {
        let normalized = Zeroizing::new(value.trim().to_ascii_uppercase());
        let mut parts = normalized.split('-');
        let prefix = parts.next().ok_or(SetupCodeError::Format)?;
        let mac_text = parts.next().ok_or(SetupCodeError::Format)?;
        let secret_text = parts.next().ok_or(SetupCodeError::Format)?;
        let crc_text = parts.next().ok_or(SetupCodeError::Format)?;
        if parts.next().is_some()
            || prefix != SETUP_CODE_PREFIX
            || mac_text.len() != STA_MAC_HEX_LEN
            || secret_text.len() != SECRET_BASE32_LEN
            || crc_text.len() != CRC_HEX_LEN
        {
            return Err(SetupCodeError::Format);
        }

        let checksum_input = Zeroizing::new(format!("{prefix}-{mac_text}-{secret_text}"));
        let expected_crc =
            u32::from_str_radix(crc_text, 16).map_err(|_| SetupCodeError::Checksum)?;
        if crc32fast::hash(checksum_input.as_bytes()) != expected_crc {
            return Err(SetupCodeError::Checksum);
        }

        let sta_mac = decode_mac(mac_text)?;
        let secret = decode_base32_secret(secret_text)?;
        if secret.iter().all(|byte| *byte == secret[0]) {
            return Err(SetupCodeError::Secret);
        }
        Ok(Self { sta_mac, secret })
    }

    pub fn sta_mac(&self) -> [u8; 6] {
        self.sta_mac
    }

    pub fn matches_softap_ssid(&self, ssid: &str) -> bool {
        let Some(suffix) = ssid
            .strip_prefix("TSYD-")
            .and_then(|value| value.strip_suffix("-SETUP"))
        else {
            return false;
        };
        suffix.len() == 6
            && suffix.eq_ignore_ascii_case(
                &self.sta_mac[3..]
                    .iter()
                    .map(|byte| format!("{byte:02X}"))
                    .collect::<String>(),
            )
    }

    pub fn derive_softap_psk(&self) -> Zeroizing<String> {
        let digest = Zeroizing::new(hmac_sha256(self.secret.as_slice(), &[SOFTAP_PSK_LABEL]));
        let encoded = encode_base32_prefix(digest.as_slice(), SOFTAP_PSK_LEN);
        Zeroizing::new(encoded)
    }

    pub fn compute_proof(
        &self,
        session_id: u32,
        nonce: &[u8; 16],
        challenge_sta_mac: &[u8; 6],
        transport: u8,
    ) -> Result<Zeroizing<[u8; 32]>, SetupCodeError> {
        if session_id == 0 || challenge_sta_mac != &self.sta_mac || transport != 2 && transport != 3
        {
            return Err(SetupCodeError::Format);
        }
        let session = session_id.to_le_bytes();
        Ok(Zeroizing::new(hmac_sha256(
            self.secret.as_slice(),
            &[
                SETUP_PROOF_LABEL,
                &session,
                nonce,
                challenge_sta_mac,
                &[transport],
            ],
        )))
    }
}

impl Drop for SetupCode {
    fn drop(&mut self) {
        self.sta_mac.zeroize();
    }
}

fn decode_mac(value: &str) -> Result<[u8; 6], SetupCodeError> {
    let mut mac = [0; 6];
    for (index, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        mac[index] = (hex_value(pair[0]).ok_or(SetupCodeError::Mac)? << 4)
            | hex_value(pair[1]).ok_or(SetupCodeError::Mac)?;
    }
    if mac.iter().all(|byte| *byte == 0) || mac.iter().all(|byte| *byte == 0xFF) || mac[0] & 1 != 0
    {
        return Err(SetupCodeError::Mac);
    }
    Ok(mac)
}

fn decode_base32_secret(value: &str) -> Result<Zeroizing<[u8; SECRET_LEN]>, SetupCodeError> {
    let mut output = Zeroizing::new([0; SECRET_LEN]);
    let mut accumulator = 0_u32;
    let mut bits = 0_u8;
    let mut output_index = 0_usize;
    for byte in value.bytes() {
        let digit = base32_value(byte).ok_or(SetupCodeError::Secret)?;
        accumulator = (accumulator << 5) | u32::from(digit);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            if output_index >= output.len() {
                return Err(SetupCodeError::Secret);
            }
            output[output_index] = (accumulator >> bits) as u8;
            output_index += 1;
        }
    }
    if output_index != output.len() || bits != 2 || accumulator & ((1_u32 << bits) - 1) != 0 {
        return Err(SetupCodeError::Secret);
    }
    Ok(output)
}

fn encode_base32_prefix(bytes: &[u8], output_len: usize) -> String {
    let mut output = String::with_capacity(output_len);
    let mut accumulator = 0_u32;
    let mut bits = 0_u8;
    let mut index = 0_usize;
    while output.len() < output_len {
        while bits < 5 {
            accumulator = (accumulator << 8) | u32::from(bytes[index]);
            index += 1;
            bits += 8;
        }
        bits -= 5;
        output.push(BASE32_ALPHABET[((accumulator >> bits) & 0x1F) as usize] as char);
    }
    output
}

fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> [u8; 32] {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().into()
}

fn hex_value(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn base32_value(value: u8) -> Option<u8> {
    match value {
        b'A'..=b'Z' => Some(value - b'A'),
        b'2'..=b'7' => Some(value - b'2' + 26),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_code() -> String {
        let prefix = "TSYD1-02123456789A-AAAQEAYEAUDAOCAJBIFQYDIOB4";
        format!("{prefix}-{:08X}", crc32fast::hash(prefix.as_bytes()))
    }

    #[test]
    fn parses_the_fixed_setup_code_and_matches_the_softap_identity() {
        let code = SetupCode::parse(&synthetic_code()).unwrap();
        assert_eq!(code.sta_mac(), [0x02, 0x12, 0x34, 0x56, 0x78, 0x9A]);
        assert!(code.matches_softap_ssid("TSYD-56789A-SETUP"));
        assert!(!code.matches_softap_ssid("TSYD-56789B-SETUP"));
    }

    #[test]
    fn derives_the_same_softap_psk_as_the_master_golden_vector() {
        let code = SetupCode::parse(&synthetic_code()).unwrap();
        assert_eq!(&*code.derive_softap_psk(), "RBGQ47NCNWFGADFGEGZP");
    }

    #[test]
    fn computes_the_same_setup_proof_as_the_master_golden_vector() {
        let code = SetupCode::parse(&synthetic_code()).unwrap();
        let nonce = [
            0x65, 0x9C, 0xF0, 0xE0, 0x04, 0xDD, 0x2C, 0x3B, 0xA0, 0x4B, 0x92, 0xC0, 0x66, 0xBD,
            0x6B, 0x31,
        ];
        assert_eq!(
            &*code
                .compute_proof(0x1122_3344, &nonce, &code.sta_mac(), 2)
                .unwrap(),
            &[
                0x40, 0x39, 0xCE, 0x30, 0xBB, 0xFC, 0x88, 0xA8, 0xCE, 0x41, 0x82, 0xD7, 0x12, 0x87,
                0xD3, 0x20, 0x41, 0x1C, 0xEA, 0xB5, 0xCA, 0xE2, 0x49, 0x3D, 0x3C, 0x2F, 0x63, 0x28,
                0x64, 0xF9, 0xD5, 0x9C,
            ]
        );
    }

    #[test]
    fn rejects_bad_checksum_multicast_mac_and_noncanonical_base32() {
        let mut bad_checksum = synthetic_code();
        bad_checksum.replace_range(bad_checksum.len() - 1.., "0");
        assert_eq!(
            SetupCode::parse(&bad_checksum).err(),
            Some(SetupCodeError::Checksum)
        );

        let prefix = "TSYD1-03123456789A-AAAQEAYEAUDAOCAJBIFQYDIOB4";
        let multicast = format!("{prefix}-{:08X}", crc32fast::hash(prefix.as_bytes()));
        assert_eq!(
            SetupCode::parse(&multicast).err(),
            Some(SetupCodeError::Mac)
        );

        let prefix = "TSYD1-02123456789A-AAAQEAYEAUDAOCAJBIFQYDIOB5";
        let padded_bits = format!("{prefix}-{:08X}", crc32fast::hash(prefix.as_bytes()));
        assert_eq!(
            SetupCode::parse(&padded_bits).err(),
            Some(SetupCodeError::Secret)
        );
    }
}
