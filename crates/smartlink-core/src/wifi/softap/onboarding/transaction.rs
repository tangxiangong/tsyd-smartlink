//! 通过 SoftAP TCP 鉴权并提交配网凭据，按设备响应区分可重试的传输故障。

use smartlink_storage::diagnostics;
use std::time::Duration;

use crate::{
    wifi::onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingState,
    },
    wifi::softap::transport::SoftApTcpSession,
};

use super::{DEVICE_TCP_PORT, SOFTAP_ADDRESS, SOFTAP_TCP_WAIT};

const SOFTAP_TCP_ATTEMPT_WAIT: Duration = Duration::from_secs(2);
const SOFTAP_TCP_SESSION_RETRY_DELAY: Duration = Duration::from_millis(500);
/*
 * Slave 在尚未绑定客户端时每 200 ms 用 AT+SOCKET? 补偿可能丢失的 SocketSeed。
 * 首帧至少覆盖四个对账周期，避免 TCP 已握手但 seed 尚未发布时丢弃 AuthRequest。
 */
const SOFTAP_TCP_SEED_SETTLE: Duration = Duration::from_secs(1);

#[derive(Clone, Copy)]
struct SoftApControlEndpoint {
    host: std::net::Ipv4Addr,
    port: u16,
    total_wait: Duration,
    seed_settle: Duration,
}

/// 在触发 WJAP 前完成可恢复的鉴权、凭据上传和第一阶段 COMMIT。
///
/// 2939 的 AP、TCP server 与派生 seed 生命周期并非原子切换。TCP 写入成功也只
/// 代表数据进入主机缓冲区；若 BEGIN/CHUNK/COMMIT 响应在链路稳定前丢失，则重新
/// 建连、重新鉴权并从 BEGIN 幂等重放。第一阶段 COMMIT 获得 ACK 后才返回，确保
/// 后续触发 WJAP 时设备已经完整接收凭据。
pub(super) async fn prepare_softap_provision_transaction(
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    target_ssid: &str,
    target_password: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    prepare_softap_provision_transaction_at(
        SoftApControlEndpoint {
            host: SOFTAP_ADDRESS,
            port: DEVICE_TCP_PORT,
            total_wait: SOFTAP_TCP_WAIT,
            seed_settle: SOFTAP_TCP_SEED_SETTLE,
        },
        state,
        generation,
        pairing_pin,
        target_ssid,
        target_password,
        profile_id,
    )
    .await
}

async fn prepare_softap_provision_transaction_at(
    endpoint: SoftApControlEndpoint,
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    target_ssid: &str,
    target_password: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    let deadline = std::time::Instant::now() + endpoint.total_wait;
    let started_at = std::time::Instant::now();
    let mut attempt = 0u32;
    let mut expected_session_id = None;

    diagnostics::event(
        "INFO",
        "softap.control_tcp.connecting",
        &format!(
            "generation={generation} endpoint={}:{} wait_ms={}",
            endpoint.host,
            endpoint.port,
            endpoint.total_wait.as_millis()
        ),
    );

    loop {
        attempt = attempt.saturating_add(1);
        state.ensure_current(generation)?;
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                None,
                true,
            ));
        }

        let (mut session, session_id) = connect_and_authenticate_softap_at(
            SoftApControlEndpoint {
                total_wait: remaining,
                ..endpoint
            },
            state,
            generation,
            pairing_pin,
            profile_id,
        )
        .await?;
        if expected_session_id.is_some_and(|expected| expected != session_id) {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            ));
        }
        expected_session_id = Some(session_id);
        if let Err(error) = state.set_device_session(generation, session_id) {
            let _ = session.send_cancel(session_id, 1).await;
            return Err(error);
        }
        diagnostics::event(
            "INFO",
            "softap.authentication.succeeded",
            &format!(
                "generation={generation} device_session_id={session_id} transaction_attempt={attempt}"
            ),
        );

        let upload_result = session
            .upload_wifi_credentials(state, generation, session_id, target_ssid, target_password)
            .await;
        if let Err(error) = upload_result {
            if state.ensure_current(generation).is_err() {
                let _ = session.send_cancel(session_id, 1).await;
                return Err(error);
            }
            diagnostics::event(
                "WARN",
                "softap.credentials.transaction.retry",
                &format!(
                    "generation={generation} device_session_id={session_id} attempt={attempt} stage=upload code={:?} elapsed_ms={}",
                    error.code,
                    started_at.elapsed().as_millis()
                ),
            );
            if !softap_session_transport_retryable(error.code)
                || std::time::Instant::now() >= deadline
            {
                return Err(error);
            }
            drop(session);
            tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            continue;
        }

        match session.arm_wifi_provision_commit(state, generation).await {
            Ok(()) => {
                diagnostics::event(
                    "INFO",
                    "softap.credentials.commit_armed",
                    &format!(
                        "generation={generation} device_session_id={session_id} transaction_attempt={attempt}"
                    ),
                );
                return Ok((session, session_id));
            }
            Err(error) => {
                if state.ensure_current(generation).is_err() {
                    let _ = session.send_cancel(session_id, 1).await;
                    return Err(error);
                }
                diagnostics::event(
                    "WARN",
                    "softap.credentials.transaction.retry",
                    &format!(
                        "generation={generation} device_session_id={session_id} attempt={attempt} stage=commit_arm code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                if !softap_session_transport_retryable(error.code)
                    || std::time::Instant::now() >= deadline
                {
                    return Err(error);
                }
                drop(session);
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            }
        }
    }
}

/// 将 SoftAP TCP 建连与一轮应用鉴权视为同一个可恢复步骤。
///
/// TCP 三次握手可能已经完成，但 2939 尚未把派生 seed 发布到 UART。仅对这种
/// 传输错误/超时重新建连；PIN 错误、锁定、协议错误和取消都立即返回。
async fn connect_and_authenticate_softap_at(
    endpoint: SoftApControlEndpoint,
    state: &WifiOnboardingState,
    generation: u64,
    pairing_pin: &str,
    profile_id: u16,
) -> Result<(SoftApTcpSession, u32), WifiOnboardingErrorDto> {
    let deadline = std::time::Instant::now() + endpoint.total_wait;
    let started_at = std::time::Instant::now();
    let mut attempt = 0u32;

    loop {
        attempt = attempt.saturating_add(1);
        state.ensure_current(generation)?;
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNetworkUnreachable,
                None,
                true,
            ));
        }
        let connect_wait = remaining.min(SOFTAP_TCP_ATTEMPT_WAIT);
        let session = SoftApTcpSession::connect(
            endpoint.host,
            endpoint.port,
            state,
            generation,
            connect_wait,
            profile_id,
        )
        .await;
        let mut session = match session {
            Ok(session) => session,
            Err(error)
                if softap_session_transport_retryable(error.code)
                    && std::time::Instant::now() < deadline =>
            {
                diagnostics::event(
                    "WARN",
                    "softap.control_session.connect.retry",
                    &format!(
                        "generation={generation} attempt={attempt} code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
                continue;
            }
            Err(error) => return Err(error),
        };

        // TCP listen 建连成功不等于 2939 已经把派生 seed 发布到 UART。
        // 给 Slave 的 SoftAP 专用 SOCKET? 对账一个周期，避免首个鉴权帧早于 seed。
        tokio::time::sleep(endpoint.seed_settle).await;
        state.ensure_current(generation)?;

        match session
            .begin_authenticated_session(state, generation, pairing_pin)
            .await
        {
            Ok(session_id) => return Ok((session, session_id)),
            Err(error)
                if softap_session_transport_retryable(error.code)
                    && std::time::Instant::now() < deadline =>
            {
                diagnostics::event(
                    "WARN",
                    "softap.control_session.authentication.retry",
                    &format!(
                        "generation={generation} attempt={attempt} code={:?} elapsed_ms={}",
                        error.code,
                        started_at.elapsed().as_millis()
                    ),
                );
                drop(session);
                tokio::time::sleep(SOFTAP_TCP_SESSION_RETRY_DELAY).await;
            }
            Err(error) => return Err(error),
        }
    }
}

const fn softap_session_transport_retryable(code: WifiOnboardingErrorCode) -> bool {
    matches!(
        code,
        WifiOnboardingErrorCode::DeviceNetworkUnreachable | WifiOnboardingErrorCode::TimedOut
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi::onboarding::WifiOnboardingMethod;

    async fn read_test_frame(
        stream: &mut tokio::net::TcpStream,
    ) -> smartlink_protocol::common::ProductFrame {
        use tokio::io::AsyncReadExt as _;

        let mut parser = smartlink_protocol::common::wifi::envelope::WifiEnvelopeParser::new();
        let mut bytes = [0u8; 256];
        loop {
            let length = stream.read(&mut bytes).await.unwrap();
            assert_ne!(length, 0, "test peer closed before a complete request");
            if let Some(decoded) = parser.push_bytes(&bytes[..length]).into_iter().next() {
                let frame = decoded.unwrap();
                return smartlink_protocol::common::ProductFrame::try_from(&frame).unwrap();
            }
        }
    }

    async fn write_test_frame(
        stream: &mut tokio::net::TcpStream,
        frame: smartlink_protocol::common::ProductFrame,
    ) {
        use tokio::io::AsyncWriteExt as _;

        let encoded =
            smartlink_protocol::common::wifi::envelope::encode_wifi_envelope(&frame.encode());
        stream.write_all(&encoded).await.unwrap();
    }

    #[test]
    fn softap_session_retries_only_transport_failures() {
        assert!(softap_session_transport_retryable(
            WifiOnboardingErrorCode::DeviceNetworkUnreachable
        ));
        assert!(softap_session_transport_retryable(
            WifiOnboardingErrorCode::TimedOut
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::PairingPinInvalid
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::PairingPinLocked
        ));
        assert!(!softap_session_transport_retryable(
            WifiOnboardingErrorCode::Internal
        ));
    }

    #[test]
    fn softap_session_reconnects_after_first_tcp_peer_returns_eof() {
        for profile_id in [1, 2, 3] {
            crate::desktop::host::async_runtime::block_on(async {
                use smartlink_protocol::common::{FrameType, ProductFrame};

                let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                    .await
                    .unwrap();
                let port = listener.local_addr().unwrap().port();
                let server = crate::desktop::host::async_runtime::spawn(async move {
                    let (first, _) = listener.accept().await.unwrap();
                    drop(first);

                    let (mut second, _) = listener.accept().await.unwrap();
                    let auth = read_test_frame(&mut second).await;
                    assert_eq!(auth.profile_id(), profile_id);
                    assert_eq!(auth.frame_type(), FrameType::AuthRequest);
                    write_test_frame(
                        &mut second,
                        ProductFrame::new_for_profile(
                            profile_id,
                            FrameType::AuthResult,
                            auth.seq(),
                            &[0],
                        )
                        .unwrap(),
                    )
                    .await;

                    let begin = read_test_frame(&mut second).await;
                    assert_eq!(begin.profile_id(), profile_id);
                    assert_eq!(begin.frame_type(), FrameType::SetupAuthBegin);
                    let mut challenge = [0u8; 26];
                    challenge[..4].copy_from_slice(&0x1234_5678_u32.to_le_bytes());
                    challenge[4..20].fill(0xA5);
                    challenge[20..26].copy_from_slice(&[0x02, 0x11, 0x22, 0x33, 0x44, 0x55]);
                    write_test_frame(
                        &mut second,
                        ProductFrame::new_for_profile(
                            profile_id,
                            FrameType::SetupAuthChallenge,
                            begin.seq(),
                            &challenge,
                        )
                        .unwrap(),
                    )
                    .await;
                });

                let state = WifiOnboardingState::default();
                state.prepare(7, WifiOnboardingMethod::Softap).unwrap();
                let (_session, session_id) = connect_and_authenticate_softap_at(
                    SoftApControlEndpoint {
                        host: std::net::Ipv4Addr::LOCALHOST,
                        port,
                        total_wait: Duration::from_secs(3),
                        seed_settle: Duration::from_millis(10),
                    },
                    &state,
                    7,
                    "123456",
                    profile_id,
                )
                .await
                .unwrap();

                assert_eq!(session_id, 0x1234_5678);
                server.await.unwrap();
            });
        }
    }

    #[test]
    fn softap_transaction_reconnects_and_replays_credentials_after_upload_timeout() {
        for profile_id in [1, 2, 3] {
            crate::desktop::host::async_runtime::block_on(async {
                use smartlink_protocol::common::{FrameType, ProductFrame};

                let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                    .await
                    .unwrap();
                let port = listener.local_addr().unwrap().port();
                let server = crate::desktop::host::async_runtime::spawn(async move {
                    let (mut first, _) = listener.accept().await.unwrap();
                    respond_to_test_authentication(&mut first, 0x1234_5678, profile_id).await;
                    let lost_begin = read_test_frame(&mut first).await;
                    assert_eq!(lost_begin.profile_id(), profile_id);
                    assert_eq!(lost_begin.frame_type(), FrameType::WifiProvisionBegin);
                    /* SoftAP 直接响应超时为 3 秒；保持首连接略长于该窗口。 */
                    tokio::time::sleep(Duration::from_millis(3_100)).await;
                    drop(first);

                    let (mut second, _) = listener.accept().await.unwrap();
                    respond_to_test_authentication(&mut second, 0x1234_5678, profile_id).await;
                    let begin = read_test_frame(&mut second).await;
                    assert_eq!(begin.profile_id(), profile_id);
                    assert_eq!(begin.frame_type(), FrameType::WifiProvisionBegin);
                    write_test_frame(
                        &mut second,
                        ProductFrame::new_for_profile(profile_id, FrameType::Ack, begin.seq(), &[])
                            .unwrap(),
                    )
                    .await;
                    let chunk = read_test_frame(&mut second).await;
                    assert_eq!(chunk.profile_id(), profile_id);
                    assert_eq!(chunk.frame_type(), FrameType::WifiProvisionChunk);
                    assert_eq!(begin.payload(), &[6, 8]);
                    assert_eq!(chunk.payload(), b"\0iPhonepassword");
                    write_test_frame(
                        &mut second,
                        ProductFrame::new_for_profile(profile_id, FrameType::Ack, chunk.seq(), &[])
                            .unwrap(),
                    )
                    .await;
                    let commit = read_test_frame(&mut second).await;
                    assert_eq!(commit.profile_id(), profile_id);
                    assert_eq!(commit.frame_type(), FrameType::WifiProvisionCommit);
                    write_test_frame(
                        &mut second,
                        ProductFrame::new_for_profile(
                            profile_id,
                            FrameType::Ack,
                            commit.seq(),
                            &[],
                        )
                        .unwrap(),
                    )
                    .await;
                });

                let state = WifiOnboardingState::default();
                state.prepare(9, WifiOnboardingMethod::Softap).unwrap();
                let (session, session_id) = prepare_softap_provision_transaction_at(
                    SoftApControlEndpoint {
                        host: std::net::Ipv4Addr::LOCALHOST,
                        port,
                        total_wait: Duration::from_secs(8),
                        seed_settle: Duration::from_millis(10),
                    },
                    &state,
                    9,
                    "123456",
                    "iPhone",
                    "password",
                    profile_id,
                )
                .await
                .unwrap();

                assert_eq!(session_id, 0x1234_5678);
                drop(session);
                server.await.unwrap();
            });
        }
    }

    async fn respond_to_test_authentication(
        stream: &mut tokio::net::TcpStream,
        session_id: u32,
        profile_id: u16,
    ) {
        use smartlink_protocol::common::{FrameType, ProductFrame};

        let auth = read_test_frame(stream).await;
        assert_eq!(auth.profile_id(), profile_id);
        assert_eq!(auth.frame_type(), FrameType::AuthRequest);
        write_test_frame(
            stream,
            ProductFrame::new_for_profile(profile_id, FrameType::AuthResult, auth.seq(), &[0])
                .unwrap(),
        )
        .await;
        let begin = read_test_frame(stream).await;
        assert_eq!(begin.profile_id(), profile_id);
        assert_eq!(begin.frame_type(), FrameType::SetupAuthBegin);
        let mut challenge = [0u8; 26];
        challenge[..4].copy_from_slice(&session_id.to_le_bytes());
        write_test_frame(
            stream,
            ProductFrame::new_for_profile(
                profile_id,
                FrameType::SetupAuthChallenge,
                begin.seq(),
                &challenge,
            )
            .unwrap(),
        )
        .await;
    }
}
