//! SoftAP 专用 TCP 传输、鉴权和 WiFi 凭据提交。
//!
//! 本模块只服务 `WifiOnboardingMethod::Softap`。蓝牙连接和 BLE 配网不得调用
//! 这里的连接、重试、超时或清理逻辑。

use std::{
    collections::VecDeque,
    net::{Ipv4Addr, SocketAddrV4},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, UdpSocket},
    time::{Instant, timeout},
};
use zeroize::Zeroizing;

use crate::{
    cpr_protocol::{CprFrame, FrameType, SetupAuthChallengePayload, wifi_provision_ack_frame},
    device_protocol::{DeviceFrame, MAX_PAYLOAD_LEN},
    wifi_envelope::{WifiEnvelopeParser, encode_wifi_envelope},
    wifi_onboarding::{
        WifiOnboardingEndpointDto, WifiOnboardingErrorCode, WifiOnboardingErrorDto,
        WifiOnboardingErrorField, WifiOnboardingState, valid_device_ipv4,
    },
};

const TCP_CONNECT_ATTEMPT: Duration = Duration::from_secs(2);
const TCP_CONNECT_POLL: Duration = Duration::from_millis(200);
const TCP_RESPONSE_TIMEOUT: Duration = Duration::from_secs(3);
const TCP_READ_POLL: Duration = Duration::from_millis(100);
const UDP_REQUEST_RETRY: Duration = Duration::from_millis(350);
const UDP_READ_POLL: Duration = Duration::from_millis(100);
const WIFI_SSID_MAX_LEN: usize = 20;
const WIFI_PASSWORD_MAX_LEN: usize = 32;
const WIFI_CREDENTIAL_CHUNK_LEN: usize = MAX_PAYLOAD_LEN - 1;
const REQUEST_SEQ_MIN: u8 = 1;
const REQUEST_SEQ_MAX: u8 = 0x7F;

pub(crate) struct SoftApTcpSession {
    stream: TcpStream,
    parser: WifiEnvelopeParser,
    pending: VecDeque<CprFrame>,
    next_seq: u8,
    profile_id: u16,
}

/// 设备加入目标局域网后，用广播发现并单播续取 SoftAP 配网终态。
///
/// 2939 执行 `WJAP` 会停止此前的 AP/TCP server，因此这个传输与热点阶段的
/// `SoftApTcpSession` 完全独立。设备只在当前 SoftAP session 的结果窗口打开
/// UDP server；首个通过 PIN 和 session challenge 的客户端成为回包目标。
pub(crate) struct SoftApUdpSession {
    socket: UdpSocket,
    broadcasts: Vec<SocketAddrV4>,
    peer: Option<SocketAddrV4>,
    next_seq: u8,
    profile_id: u16,
}

/// 区分“还没收到结果”的链路故障与“已经收到设备终态”。
///
/// 前者表示 UDP 发现/传输失败；后者必须直接呈现设备终态，不能改走其他配网方式。
#[derive(Debug)]
pub(crate) enum SoftApProvisionResultError {
    Transport(WifiOnboardingErrorDto),
    Definitive(WifiOnboardingErrorDto),
}

impl SoftApProvisionResultError {
    pub(crate) fn into_error(self) -> WifiOnboardingErrorDto {
        match self {
            Self::Transport(error) | Self::Definitive(error) => error,
        }
    }
}

impl SoftApTcpSession {
    pub(crate) async fn begin_authenticated_session(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        pairing_pin: &str,
    ) -> Result<u32, WifiOnboardingErrorDto> {
        if pairing_pin.len() != 6 || !pairing_pin.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            ));
        }
        let auth = self
            .request(
                state,
                generation,
                FrameType::AuthRequest,
                pairing_pin.as_bytes(),
                &[FrameType::AuthResult],
                TCP_RESPONSE_TIMEOUT,
            )
            .await?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.auth.result.received",
            &format!("generation={generation} raw_result={:?}", auth.payload()),
        );
        match auth.payload() {
            [0] => {}
            [1] | [3] => {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::PairingPinInvalid,
                    Some(WifiOnboardingErrorField::SoftApDevice),
                    true,
                ));
            }
            [2] => {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::PairingPinLocked,
                    Some(WifiOnboardingErrorField::SoftApDevice),
                    true,
                ));
            }
            _ => return Err(WifiOnboardingErrorDto::internal()),
        }
        let response = self
            .request(
                state,
                generation,
                FrameType::SetupAuthBegin,
                &[],
                &[FrameType::SetupAuthChallenge],
                TCP_RESPONSE_TIMEOUT,
            )
            .await?;
        let session = SetupAuthChallengePayload::decode(response.payload())
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.control_tcp.session.discovered",
            &format!(
                "generation={generation} device_session_id={}",
                session.session_id
            ),
        );
        if session.session_id == 0 {
            return Err(WifiOnboardingErrorDto::internal());
        }
        Ok(session.session_id)
    }

    pub(crate) async fn connect(
        host: Ipv4Addr,
        port: u16,
        state: &WifiOnboardingState,
        generation: u64,
        wait_duration: Duration,
        profile_id: u16,
    ) -> Result<Self, WifiOnboardingErrorDto> {
        if port == 0 {
            return Err(WifiOnboardingErrorDto::internal());
        }
        let address = SocketAddrV4::new(host, port);
        let deadline = Instant::now() + wait_duration;
        let started_at = Instant::now();
        let mut attempt = 0u32;
        loop {
            attempt = attempt.saturating_add(1);
            state.ensure_current(generation)?;
            match timeout(TCP_CONNECT_ATTEMPT, TcpStream::connect(address)).await {
                Ok(Ok(stream)) => {
                    if let Err(raw_error) = stream.set_nodelay(true) {
                        crate::diagnostic_log::event(
                            "ERROR",
                            "softap.control_tcp.configure.failed",
                            &format!(
                                "generation={generation} endpoint={address} attempt={attempt} raw_error={raw_error:?}"
                            ),
                        );
                        return Err(WifiOnboardingErrorDto::internal());
                    }
                    crate::diagnostic_log::event(
                        "INFO",
                        "softap.control_tcp.connected",
                        &format!(
                            "generation={generation} endpoint={address} attempt={attempt} elapsed_ms={}",
                            started_at.elapsed().as_millis()
                        ),
                    );
                    return Ok(Self {
                        stream,
                        parser: WifiEnvelopeParser::new(),
                        pending: VecDeque::new(),
                        next_seq: REQUEST_SEQ_MIN,
                        profile_id,
                    });
                }
                Ok(Err(raw_error)) if Instant::now() < deadline => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "softap.control_tcp.retry",
                        &format!(
                            "generation={generation} endpoint={address} attempt={attempt} raw_error={raw_error:?}"
                        ),
                    );
                    tokio::time::sleep(TCP_CONNECT_POLL).await;
                }
                Err(raw_error) if Instant::now() < deadline => {
                    crate::diagnostic_log::event(
                        "WARN",
                        "softap.control_tcp.retry",
                        &format!(
                            "generation={generation} endpoint={address} attempt={attempt} raw_error={raw_error:?}"
                        ),
                    );
                    tokio::time::sleep(TCP_CONNECT_POLL).await;
                }
                Ok(Err(raw_error)) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.control_tcp.exhausted",
                        &format!(
                            "generation={generation} endpoint={address} attempt={attempt} elapsed_ms={} raw_error={raw_error:?}",
                            started_at.elapsed().as_millis()
                        ),
                    );
                    return Err(network_unreachable());
                }
                Err(raw_error) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.control_tcp.exhausted",
                        &format!(
                            "generation={generation} endpoint={address} attempt={attempt} elapsed_ms={} raw_error={raw_error:?}",
                            started_at.elapsed().as_millis()
                        ),
                    );
                    return Err(network_unreachable());
                }
            }
        }
    }

    /// 只上传一次目标 WiFi 凭据，不在这里提交连接。
    ///
    /// SoftAP 的 `AT+WJAP` 会让当前 TCP seed 暂时失效；提交与结果等待必须由
    /// onboarding 层在可重连的会话中单独执行。
    pub(crate) async fn upload_wifi_credentials(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        session_id: u32,
        ssid: &str,
        password: &str,
    ) -> Result<(), WifiOnboardingErrorDto> {
        validate_credentials(ssid.as_bytes(), password.as_bytes())?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.credentials.provision.begin",
            &format!("generation={generation} device_session_id={session_id} target_ssid={ssid:?}"),
        );
        self.request(
            state,
            generation,
            FrameType::WifiProvisionBegin,
            &[ssid.len() as u8, password.len() as u8],
            &[FrameType::Ack],
            TCP_RESPONSE_TIMEOUT,
        )
        .await?;

        let mut credentials = Zeroizing::new(Vec::with_capacity(ssid.len() + password.len()));
        credentials.extend_from_slice(ssid.as_bytes());
        credentials.extend_from_slice(password.as_bytes());
        for (chunk_index, chunk) in credentials.chunks(WIFI_CREDENTIAL_CHUNK_LEN).enumerate() {
            let offset = chunk_index * WIFI_CREDENTIAL_CHUNK_LEN;
            let mut payload = Zeroizing::new(Vec::with_capacity(chunk.len() + 1));
            payload.push(offset as u8);
            payload.extend_from_slice(chunk);
            self.request(
                state,
                generation,
                FrameType::WifiProvisionChunk,
                &payload,
                &[FrameType::Ack],
                TCP_RESPONSE_TIMEOUT,
            )
            .await?;
        }

        Ok(())
    }

    /// 明确确认设备已经完整接收凭据，但尚未开始切换 WiFi 链路。
    ///
    /// 只有收到这条 ACK 后，下一条 COMMIT 才会触发设备执行 STA 入网。这样当前
    /// SoftAP 连接即使在 WJAP 时断开，凭据接收事实也已经由端到端响应确认。
    pub(crate) async fn arm_wifi_provision_commit(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
    ) -> Result<(), WifiOnboardingErrorDto> {
        self.request(
            state,
            generation,
            FrameType::WifiProvisionCommit,
            &[],
            &[FrameType::Ack],
            TCP_RESPONSE_TIMEOUT,
        )
        .await?;
        Ok(())
    }

    /// 触发已经武装的 SoftAP 配网事务，不等待即将失效的旧 TCP seed。
    pub(crate) async fn trigger_wifi_provision_commit(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let seq = self.take_seq();
        let frame =
            CprFrame::new_for_profile(self.profile_id, FrameType::WifiProvisionCommit, seq, &[])
                .map_err(|_| WifiOnboardingErrorDto::internal())?;
        self.write_frame(state, generation, &frame).await
    }

    pub(crate) async fn send_cancel(
        &mut self,
        session_id: u32,
        reason: u8,
    ) -> Result<(), WifiOnboardingErrorDto> {
        let seq = self.take_seq();
        crate::diagnostic_log::event(
            "DEBUG",
            "softap.protocol.cancel",
            &format!("device_session_id={session_id} reason={reason} seq={seq}"),
        );
        let base = crate::cpr_protocol::wifi_onboarding_cancel_frame(seq, session_id, reason)
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let frame = CprFrame::new_for_profile(
            self.profile_id,
            base.frame_type(),
            base.seq(),
            base.payload(),
        )
        .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let raw = Zeroizing::new(frame.encode());
        let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
        self.stream
            .write_all(encoded.as_slice())
            .await
            .map_err(|_| WifiOnboardingErrorDto::cancelled())
    }

    async fn request(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        wait_duration: Duration,
    ) -> Result<CprFrame, WifiOnboardingErrorDto> {
        let seq = self.take_seq();
        crate::diagnostic_log::event(
            "DEBUG",
            "softap.protocol.request",
            &format!(
                "generation={generation} frame_type={frame_type:?} seq={seq} expected={expected:?} timeout_ms={}",
                wait_duration.as_millis()
            ),
        );
        let mut frame = CprFrame::new_for_profile(self.profile_id, frame_type, seq, payload)
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let write_result = self.write_frame(state, generation, &frame).await;
        frame.zeroize_payload();
        write_result?;
        self.read_matching(state, generation, seq, expected, wait_duration)
            .await
    }

    async fn write_frame(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        frame: &CprFrame,
    ) -> Result<(), WifiOnboardingErrorDto> {
        state.ensure_current(generation)?;
        let raw = Zeroizing::new(frame.encode());
        let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
        self.stream
            .write_all(encoded.as_slice())
            .await
            .map_err(|raw_error| {
                crate::diagnostic_log::event(
                    "ERROR",
                    "softap.protocol.write.failed",
                    &format!(
                        "generation={generation} frame_type={:?} seq={} raw_error={raw_error:?}",
                        frame.frame_type(),
                        frame.seq()
                    ),
                );
                network_unreachable()
            })
    }

    async fn read_matching(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        seq: u8,
        expected: &[FrameType],
        wait_duration: Duration,
    ) -> Result<CprFrame, WifiOnboardingErrorDto> {
        let deadline = Instant::now() + wait_duration;
        loop {
            state.ensure_current(generation)?;
            while let Some(frame) = self.pending.pop_front() {
                if frame.seq() == seq && expected.contains(&frame.frame_type()) {
                    crate::diagnostic_log::event(
                        "DEBUG",
                        "softap.protocol.response",
                        &format!(
                            "generation={generation} seq={seq} frame_type={:?}",
                            frame.frame_type()
                        ),
                    );
                    return Ok(frame);
                }
                if frame.seq() == seq && frame.frame_type() == FrameType::Error {
                    return Err(WifiOnboardingErrorDto::internal());
                }
            }
            if Instant::now() >= deadline {
                crate::diagnostic_log::event(
                    "ERROR",
                    "softap.protocol.response.timeout",
                    &format!(
                        "generation={generation} seq={seq} expected={expected:?} timeout_ms={}",
                        wait_duration.as_millis()
                    ),
                );
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::TimedOut,
                    None,
                    true,
                ));
            }
            let mut bytes = [0; 1024];
            let poll = TCP_READ_POLL.min(deadline - Instant::now());
            match timeout(poll, self.stream.read(&mut bytes)).await {
                Ok(Ok(0)) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.protocol.read.eof",
                        &format!("generation={generation} seq={seq} expected={expected:?}"),
                    );
                    return Err(network_unreachable());
                }
                Ok(Ok(length)) => {
                    for decoded in self.parser.push_bytes(&bytes[..length]) {
                        let frame = decoded
                            .map_err(|_| WifiOnboardingErrorDto::internal())
                            .and_then(|frame: DeviceFrame| {
                                CprFrame::try_from(&frame)
                                    .map_err(|_| WifiOnboardingErrorDto::internal())
                            })?;
                        if frame.profile_id() == self.profile_id {
                            self.pending.push_back(frame);
                        }
                    }
                }
                Ok(Err(raw_error)) => {
                    crate::diagnostic_log::event(
                        "ERROR",
                        "softap.protocol.read.failed",
                        &format!(
                            "generation={generation} seq={seq} expected={expected:?} raw_error={raw_error:?}"
                        ),
                    );
                    return Err(network_unreachable());
                }
                Err(_) => continue,
            }
        }
    }

    fn take_seq(&mut self) -> u8 {
        let seq = self.next_seq;
        self.next_seq = if seq == REQUEST_SEQ_MAX {
            REQUEST_SEQ_MIN
        } else {
            seq + 1
        };
        seq
    }
}

impl SoftApUdpSession {
    pub(crate) async fn bind(
        broadcast_addresses: impl IntoIterator<Item = Ipv4Addr>,
        port: u16,
        profile_id: u16,
    ) -> Result<Self, WifiOnboardingErrorDto> {
        if port == 0 {
            return Err(WifiOnboardingErrorDto::internal());
        }
        let mut broadcasts = broadcast_addresses
            .into_iter()
            .filter(|address| !address.is_unspecified())
            .map(|address| SocketAddrV4::new(address, port))
            .collect::<Vec<_>>();
        broadcasts.sort_unstable();
        broadcasts.dedup();
        if broadcasts.is_empty() {
            return Err(WifiOnboardingErrorDto::internal());
        }
        let socket = UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0))
            .await
            .map_err(|_| network_unreachable())?;
        socket
            .set_broadcast(true)
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        Ok(Self {
            socket,
            broadcasts,
            peer: None,
            next_seq: REQUEST_SEQ_MIN,
            profile_id,
        })
    }

    pub(crate) async fn begin_authenticated_session(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        pairing_pin: &str,
        wait_duration: Duration,
    ) -> Result<u32, WifiOnboardingErrorDto> {
        if pairing_pin.len() != 6 || !pairing_pin.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SoftApDevice),
                true,
            ));
        }
        let deadline = Instant::now() + wait_duration;
        let auth = self
            .request_until(
                state,
                generation,
                FrameType::AuthRequest,
                pairing_pin.as_bytes(),
                &[FrameType::AuthResult],
                deadline,
            )
            .await?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.result_udp.auth.received",
            &format!("generation={generation} result={:?}", auth.payload()),
        );
        match auth.payload() {
            [0] => {}
            [1] | [3] => {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::PairingPinInvalid,
                    Some(WifiOnboardingErrorField::SoftApDevice),
                    true,
                ));
            }
            [2] => {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::PairingPinLocked,
                    Some(WifiOnboardingErrorField::SoftApDevice),
                    true,
                ));
            }
            _ => return Err(WifiOnboardingErrorDto::internal()),
        }
        let response = self
            .request_until(
                state,
                generation,
                FrameType::SetupAuthBegin,
                &[],
                &[FrameType::SetupAuthChallenge],
                deadline,
            )
            .await?;
        let session = SetupAuthChallengePayload::decode(response.payload())
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.result_udp.session.discovered",
            &format!(
                "generation={generation} device_session_id={}",
                session.session_id
            ),
        );
        (session.session_id != 0)
            .then_some(session.session_id)
            .ok_or_else(WifiOnboardingErrorDto::internal)
    }

    pub(crate) async fn wait_wifi_provision_result(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        session_id: u32,
        wait_duration: Duration,
    ) -> Result<WifiOnboardingEndpointDto, SoftApProvisionResultError> {
        let result = self
            .request_until(
                state,
                generation,
                FrameType::WifiProvisionCommit,
                &[],
                &[FrameType::WifiProvisionResult],
                Instant::now() + wait_duration,
            )
            .await
            .map_err(SoftApProvisionResultError::Transport)?;
        crate::diagnostic_log::event(
            "INFO",
            "softap.result_udp.provision_result.received",
            &format!(
                "generation={generation} device_session_id={session_id} payload_len={} status={:?}",
                result.payload().len(),
                result.payload().first()
            ),
        );
        let parsed = parse_provision_result(result.payload())
            .map_err(SoftApProvisionResultError::Definitive)?;
        let base_ack = wifi_provision_ack_frame(result.seq(), session_id).map_err(|_| {
            SoftApProvisionResultError::Definitive(WifiOnboardingErrorDto::internal())
        })?;
        let ack = CprFrame::new_for_profile(
            self.profile_id,
            base_ack.frame_type(),
            base_ack.seq(),
            base_ack.payload(),
        )
        .map_err(|_| SoftApProvisionResultError::Definitive(WifiOnboardingErrorDto::internal()))?;
        for attempt in 0..3 {
            self.send_frame(state, generation, &ack)
                .await
                .map_err(SoftApProvisionResultError::Transport)?;
            if attempt < 2 {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
        Ok(parsed)
    }

    async fn request_until(
        &mut self,
        state: &WifiOnboardingState,
        generation: u64,
        frame_type: FrameType,
        payload: &[u8],
        expected: &[FrameType],
        deadline: Instant,
    ) -> Result<CprFrame, WifiOnboardingErrorDto> {
        let seq = self.take_seq();
        let frame = CprFrame::new_for_profile(self.profile_id, frame_type, seq, payload)
            .map_err(|_| WifiOnboardingErrorDto::internal())?;
        let raw = Zeroizing::new(frame.encode());
        let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
        let mut next_send = Instant::now();
        let mut bytes = [0u8; 1024];
        loop {
            state.ensure_current(generation)?;
            let now = Instant::now();
            if now >= deadline {
                crate::diagnostic_log::event(
                    "ERROR",
                    "softap.result_udp.response.timeout",
                    &format!(
                        "generation={generation} frame_type={frame_type:?} seq={seq} expected={expected:?}"
                    ),
                );
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::TimedOut,
                    None,
                    true,
                ));
            }
            if now >= next_send {
                if let Some(peer) = self.peer {
                    self.socket
                        .send_to(encoded.as_slice(), peer)
                        .await
                        .map_err(|_| network_unreachable())?;
                } else {
                    let mut sent = false;
                    for target in &self.broadcasts {
                        if self
                            .socket
                            .send_to(encoded.as_slice(), target)
                            .await
                            .is_ok()
                        {
                            sent = true;
                        }
                    }
                    if !sent {
                        return Err(network_unreachable());
                    }
                }
                next_send = now + UDP_REQUEST_RETRY;
            }
            let poll = UDP_READ_POLL.min(deadline - Instant::now());
            let Ok(received) = timeout(poll, self.socket.recv_from(&mut bytes)).await else {
                continue;
            };
            let (length, source) = received.map_err(|_| network_unreachable())?;
            let std::net::SocketAddr::V4(source) = source else {
                continue;
            };
            let mut parser = WifiEnvelopeParser::new();
            for decoded in parser.push_bytes(&bytes[..length]) {
                let decoded: DeviceFrame =
                    decoded.map_err(|_| WifiOnboardingErrorDto::internal())?;
                let response =
                    CprFrame::try_from(&decoded).map_err(|_| WifiOnboardingErrorDto::internal())?;
                if response.profile_id() != self.profile_id {
                    continue;
                }
                if response.seq() == seq && expected.contains(&response.frame_type()) {
                    self.peer = Some(source);
                    return Ok(response);
                }
                if response.seq() == seq && response.frame_type() == FrameType::Error {
                    return Err(WifiOnboardingErrorDto::internal());
                }
            }
        }
    }

    async fn send_frame(
        &self,
        state: &WifiOnboardingState,
        generation: u64,
        frame: &CprFrame,
    ) -> Result<(), WifiOnboardingErrorDto> {
        state.ensure_current(generation)?;
        let target = self.peer.ok_or_else(network_unreachable)?;
        let raw = Zeroizing::new(frame.encode());
        let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
        self.socket
            .send_to(encoded.as_slice(), target)
            .await
            .map(|_| ())
            .map_err(|_| network_unreachable())
    }

    fn take_seq(&mut self) -> u8 {
        let seq = self.next_seq;
        self.next_seq = if seq == REQUEST_SEQ_MAX {
            REQUEST_SEQ_MIN
        } else {
            seq + 1
        };
        seq
    }
}

fn network_unreachable() -> WifiOnboardingErrorDto {
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::DeviceNetworkUnreachable,
        None,
        true,
    )
}

fn validate_credentials(ssid: &[u8], password: &[u8]) -> Result<(), WifiOnboardingErrorDto> {
    if ssid.is_empty() || ssid.len() > WIFI_SSID_MAX_LEN || ssid.iter().any(u8::is_ascii_control) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::WifiCredentialsRejected,
            Some(WifiOnboardingErrorField::TargetSsid),
            true,
        ));
    }
    if password.len() > WIFI_PASSWORD_MAX_LEN || password.iter().any(u8::is_ascii_control) {
        return Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::WifiCredentialsRejected,
            Some(WifiOnboardingErrorField::TargetPassword),
            true,
        ));
    }
    Ok(())
}

fn parse_provision_result(
    payload: &[u8],
) -> Result<WifiOnboardingEndpointDto, WifiOnboardingErrorDto> {
    if payload.len() != 9 || payload[0] > 1 {
        return Err(WifiOnboardingErrorDto::internal());
    }
    if payload[0] != 0 {
        let error_code = u16::from_le_bytes([payload[1], payload[2]]);
        return Err(crate::wifi_onboarding::device_wifi_provision_error(
            error_code,
        ));
    }
    let address = Ipv4Addr::new(payload[3], payload[4], payload[5], payload[6]);
    if !valid_device_ipv4(address) {
        return Err(WifiOnboardingErrorDto::internal());
    }
    let port = u16::from_le_bytes([payload[7], payload[8]]);
    if port == 0 {
        return Err(WifiOnboardingErrorDto::internal());
    }
    Ok(WifiOnboardingEndpointDto {
        host: address.to_string(),
        port,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn decode_udp_frame(bytes: &[u8]) -> CprFrame {
        let mut parser = WifiEnvelopeParser::new();
        let decoded = parser
            .push_bytes(bytes)
            .into_iter()
            .next()
            .unwrap()
            .unwrap();
        CprFrame::try_from(&decoded).unwrap()
    }

    async fn send_udp_frame(socket: &UdpSocket, target: std::net::SocketAddr, frame: CprFrame) {
        let encoded = encode_wifi_envelope(&frame.encode());
        socket.send_to(&encoded, target).await.unwrap();
    }

    #[test]
    fn credentials_reject_control_bytes() {
        assert!(validate_credentials(b"Office", b"secret").is_ok());
        assert!(validate_credentials(b"Office\tGuest", b"secret").is_err());
        assert!(validate_credentials(b"Office", b"sec\0ret").is_err());
        assert!(validate_credentials(b"Office\x7f", b"secret").is_err());
    }

    #[test]
    fn provision_result_rejects_invalid_addresses_and_maps_authentication() {
        assert_eq!(
            parse_provision_result(&[1, 45, 0, 0, 0, 0, 0, 0, 0])
                .unwrap_err()
                .code,
            WifiOnboardingErrorCode::WifiAuthenticationFailed
        );
        assert!(parse_provision_result(&[0, 0, 0, 0, 0, 0, 0, 160, 70]).is_err());
        assert!(parse_provision_result(&[2, 0, 0, 192, 168, 1, 42, 160, 70]).is_err());
    }

    #[test]
    fn provision_result_preserves_missing_target_wifi() {
        assert_eq!(
            parse_provision_result(&[1, 69, 0, 0, 0, 0, 0, 0, 0])
                .unwrap_err()
                .code,
            WifiOnboardingErrorCode::TargetWifiNotFound
        );
    }

    #[test]
    fn udp_discovery_authenticates_and_acknowledges_the_matching_session() {
        for profile_id in [1, 2, 3] {
            tauri::async_runtime::block_on(async {
                let server = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let port = server.local_addr().unwrap().port();
                let device = tauri::async_runtime::spawn(async move {
                    let mut bytes = [0u8; 1024];

                    let (length, peer) = server.recv_from(&mut bytes).await.unwrap();
                    let auth = decode_udp_frame(&bytes[..length]).await;
                    assert_eq!(auth.profile_id(), profile_id);
                    assert_eq!(auth.frame_type(), FrameType::AuthRequest);
                    send_udp_frame(
                        &server,
                        peer,
                        CprFrame::new_for_profile(
                            profile_id,
                            FrameType::AuthResult,
                            auth.seq(),
                            &[0],
                        )
                        .unwrap(),
                    )
                    .await;

                    let (length, peer) = server.recv_from(&mut bytes).await.unwrap();
                    let begin = decode_udp_frame(&bytes[..length]).await;
                    assert_eq!(begin.profile_id(), profile_id);
                    assert_eq!(begin.frame_type(), FrameType::SetupAuthBegin);
                    let mut challenge = [0u8; 26];
                    challenge[..4].copy_from_slice(&0x1234_5678_u32.to_le_bytes());
                    send_udp_frame(
                        &server,
                        peer,
                        CprFrame::new_for_profile(
                            profile_id,
                            FrameType::SetupAuthChallenge,
                            begin.seq(),
                            &challenge,
                        )
                        .unwrap(),
                    )
                    .await;

                    let (length, peer) = server.recv_from(&mut bytes).await.unwrap();
                    let commit = decode_udp_frame(&bytes[..length]).await;
                    assert_eq!(commit.profile_id(), profile_id);
                    assert_eq!(commit.frame_type(), FrameType::WifiProvisionCommit);
                    send_udp_frame(
                        &server,
                        peer,
                        CprFrame::new_for_profile(
                            profile_id,
                            FrameType::WifiProvisionResult,
                            commit.seq(),
                            &[0, 0, 0, 192, 168, 1, 8, 0xA0, 0x46],
                        )
                        .unwrap(),
                    )
                    .await;

                    let (length, _) = server.recv_from(&mut bytes).await.unwrap();
                    let ack = decode_udp_frame(&bytes[..length]).await;
                    assert_eq!(ack.profile_id(), profile_id);
                    assert_eq!(ack.frame_type(), FrameType::WifiProvisionAck);
                    assert_eq!(ack.payload(), &0x1234_5678_u32.to_le_bytes());
                });

                let state = WifiOnboardingState::default();
                state
                    .prepare(10, crate::wifi_onboarding::WifiOnboardingMethod::Softap)
                    .unwrap();
                let mut session = SoftApUdpSession::bind([Ipv4Addr::LOCALHOST], port, profile_id)
                    .await
                    .unwrap();
                let session_id = session
                    .begin_authenticated_session(&state, 10, "123456", Duration::from_secs(2))
                    .await
                    .unwrap();
                assert_eq!(session_id, 0x1234_5678);
                let endpoint = session
                    .wait_wifi_provision_result(&state, 10, session_id, Duration::from_secs(2))
                    .await
                    .unwrap();
                assert_eq!(endpoint.host, "192.168.1.8");
                assert_eq!(endpoint.port, 18_080);
                device.await.unwrap();
            });
        }
    }
}
