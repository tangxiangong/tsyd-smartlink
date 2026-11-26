//! Wi-Fi 配网认证挑战、结果确认和取消帧。
use crate::common::{FrameType, ProductFrame, ProtocolError, read_u32_le};
const SETUP_AUTH_CHALLENGE_PAYLOAD_LEN: usize = 26;
const SETUP_AUTH_CHALLENGE_SESSION_ID_OFFSET: usize = 0;
const SETUP_AUTH_CHALLENGE_NONCE_OFFSET: usize = 4;
const SETUP_AUTH_CHALLENGE_NONCE_LEN: usize = 16;
const SETUP_AUTH_CHALLENGE_STA_MAC_OFFSET: usize = 20;
const SETUP_AUTH_CHALLENGE_STA_MAC_LEN: usize = 6;
const SETUP_AUTH_PROOF_PAYLOAD_LEN: usize = 32;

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

pub fn wifi_provision_ack_frame(
    profile_id: u16,
    seq: u8,
    session_id: u32,
) -> Result<ProductFrame, ProtocolError> {
    ProductFrame::new_for_profile(
        profile_id,
        FrameType::WifiProvisionAck,
        seq,
        &session_id.to_le_bytes(),
    )
}

pub fn setup_auth_proof_frame(
    profile_id: u16,
    seq: u8,
    proof: &[u8; SETUP_AUTH_PROOF_PAYLOAD_LEN],
) -> Result<ProductFrame, ProtocolError> {
    ProductFrame::new_for_profile(profile_id, FrameType::SetupAuthProof, seq, proof)
}

pub fn wifi_onboarding_cancel_frame(
    profile_id: u16,
    seq: u8,
    session_id: u32,
    reason: u8,
) -> Result<ProductFrame, ProtocolError> {
    let mut payload = [0; 5];
    payload[..4].copy_from_slice(&session_id.to_le_bytes());
    payload[4] = reason;
    ProductFrame::new_for_profile(profile_id, FrameType::WifiOnboardingCancel, seq, &payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::{CPR_PROFILE_ID, MAX_FRAME_LEN, decode_frame};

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
        let encoded = setup_auth_proof_frame(CPR_PROFILE_ID, 0x41, &proof)
            .unwrap()
            .encode();
        let decoded = decode_frame(&encoded).unwrap();

        assert_eq!(decoded.frame_type(), FrameType::SetupAuthProof);
        assert_eq!(decoded.seq(), 0x41);
        assert_eq!(decoded.payload(), proof);
        assert_eq!(encoded.len(), MAX_FRAME_LEN);
    }

    #[test]
    fn wifi_provision_ack_keeps_result_seq_and_session_id() {
        let frame = wifi_provision_ack_frame(CPR_PROFILE_ID, 0x42, 0x1234_5678).unwrap();

        assert_eq!(frame.frame_type(), FrameType::WifiProvisionAck);
        assert_eq!(frame.seq(), 0x42);
        assert_eq!(frame.payload(), &0x1234_5678_u32.to_le_bytes());
    }

    #[test]
    fn wifi_onboarding_cancel_contains_session_and_reason() {
        let frame = wifi_onboarding_cancel_frame(CPR_PROFILE_ID, 0x43, 0x1234_5678, 2).unwrap();

        assert_eq!(frame.frame_type(), FrameType::WifiOnboardingCancel);
        assert_eq!(frame.payload(), &[0x78, 0x56, 0x34, 0x12, 2]);
    }
}
