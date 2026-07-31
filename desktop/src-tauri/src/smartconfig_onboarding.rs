//! SmartConfig UDP scheduling, ACK validation, and post-provisioning setup
//! authentication.
//!
//! The checkout has no 2939 sender golden vector or ACK capture. Production
//! code therefore cannot construct a dialect yet. The generic scheduling and
//! validation framework remains testable with explicitly synthetic fixtures,
//! without inventing a packet format or importing an unrelated vendor dialect.

use std::{
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddrV4},
    pin::Pin,
    time::Duration,
};

use futures::{
    future::{Either, select},
    pin_mut,
};
use tokio::{
    net::UdpSocket,
    time::{Instant, timeout},
};
use zeroize::Zeroizing;

use crate::{
    desktop_wifi::{DesktopWifiState, SetupAuthConnectError, WifiConnectRequest},
    network_interfaces::{self, Ipv4Interface},
    setup_code::SetupCode,
    wifi_onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingMethod, WifiOnboardingPhase, WifiOnboardingStartResultDto,
        WifiOnboardingState, device_display_name,
    },
};

const DEVICE_TCP_PORT: u16 = 18_080;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(40);
const MIN_TIMEOUT_SECONDS: u16 = 10;
const MAX_TIMEOUT_SECONDS: u16 = 120;
const TCP_WAIT: Duration = Duration::from_secs(30);
const DATAGRAM_INTERVAL: Duration = Duration::from_millis(8);
const ACK_POLL_INTERVAL: Duration = Duration::from_millis(100);
const MAX_ACK_PACKET_LEN: usize = 512;
const SSID_MAX_LEN: usize = 20;
const PASSWORD_MAX_LEN: usize = 32;

pub(crate) struct SmartConfigOnboardingRequest<'a> {
    pub generation: u64,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
    pub setup_code: &'a str,
    pub bssid: Option<&'a str>,
    pub interface_id: Option<&'a str>,
    pub timeout_seconds: Option<u16>,
}

struct SmartConfigDatagram {
    bytes: Zeroizing<Vec<u8>>,
}

impl SmartConfigDatagram {
    #[cfg(test)]
    fn new(bytes: Vec<u8>) -> Result<Self, SmartConfigError> {
        if bytes.is_empty() {
            return Err(SmartConfigError::EmptyDatagram);
        }
        Ok(Self {
            bytes: Zeroizing::new(bytes),
        })
    }

    fn as_bytes(&self) -> &[u8] {
        self.bytes.as_slice()
    }
}

struct SmartConfigProgram {
    datagrams: Vec<SmartConfigDatagram>,
    send_port: u16,
    ack_layout: SmartConfigAckLayout,
}

trait SmartConfigDialect: Send + Sync {
    fn encode(
        &self,
        target_ssid: &[u8],
        password: &[u8],
        bssid: Option<[u8; 6]>,
    ) -> Result<SmartConfigProgram, SmartConfigError>;
}

fn validated_2939_dialect() -> Option<&'static dyn SmartConfigDialect> {
    // A production dialect may only be installed after the repository contains
    // a captured 2939 guide/data golden vector and matching ACK definition.
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SmartConfigAckLayout {
    packet_length: usize,
    fixed_offset: usize,
    fixed_bytes: Vec<u8>,
    sta_mac_offset: usize,
    sta_ipv4_offset: usize,
    udp_port: u16,
}

impl SmartConfigAckLayout {
    fn validate(&self) -> Result<(), SmartConfigError> {
        if self.packet_length == 0
            || self.packet_length > MAX_ACK_PACKET_LEN
            || self.fixed_bytes.is_empty()
            || self.udp_port == 0
        {
            return Err(SmartConfigError::InvalidAckLayout);
        }
        checked_range(
            self.fixed_offset,
            self.fixed_bytes.len(),
            self.packet_length,
        )?;
        checked_range(self.sta_mac_offset, 6, self.packet_length)?;
        checked_range(self.sta_ipv4_offset, 4, self.packet_length)?;
        Ok(())
    }
}

pub(crate) fn smartconfig_dialect_available() -> bool {
    validated_2939_dialect().is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SmartConfigAck {
    sta_mac: [u8; 6],
    sta_ipv4: Ipv4Addr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SmartConfigSendSummary {
    datagrams_sent: usize,
    rounds_completed: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SmartConfigError {
    MethodUnavailable,
    CredentialsInvalid,
    EmptyProgram,
    EmptyDatagram,
    InvalidAckLayout,
    InvalidAckLength,
    InvalidAckSignature,
    InvalidStaMac,
    UnexpectedStaMac,
    InvalidStaIpv4,
    Cancelled,
    TimedOut,
    DatagramIo,
}

impl SmartConfigError {
    fn to_onboarding_error(self) -> WifiOnboardingErrorDto {
        match self {
            Self::MethodUnavailable => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::MethodUnavailable,
                Some(WifiOnboardingErrorField::Method),
                false,
            ),
            Self::CredentialsInvalid => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::WifiCredentialsRejected,
                Some(WifiOnboardingErrorField::TargetSsid),
                true,
            ),
            Self::Cancelled => WifiOnboardingErrorDto::cancelled(),
            Self::TimedOut => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                Some(WifiOnboardingErrorField::Timeout),
                true,
            ),
            Self::UnexpectedStaMac | Self::InvalidStaMac => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::DeviceNotReceived,
                Some(WifiOnboardingErrorField::SetupCode),
                true,
            ),
            Self::DatagramIo => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::BroadcastIsolated,
                Some(WifiOnboardingErrorField::Interface),
                true,
            ),
            _ => WifiOnboardingErrorDto::internal(),
        }
    }
}

pub(crate) async fn run_smartconfig_onboarding(
    app: tauri::AppHandle,
    state: &WifiOnboardingState,
    desktop_wifi: &DesktopWifiState,
    request: SmartConfigOnboardingRequest<'_>,
) -> Result<WifiOnboardingStartResultDto, WifiOnboardingErrorDto> {
    let SmartConfigOnboardingRequest {
        generation,
        target_ssid,
        target_password,
        setup_code,
        bssid,
        interface_id,
        timeout_seconds,
    } = request;
    let dialect = validated_2939_dialect()
        .ok_or_else(|| SmartConfigError::MethodUnavailable.to_onboarding_error())?;
    let setup_code = SetupCode::parse(setup_code).map_err(|_| {
        WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::SetupCodeInvalid,
            Some(WifiOnboardingErrorField::SetupCode),
            true,
        )
    })?;
    let bssid = bssid.map(parse_bssid).transpose()?;
    let wait_duration = parse_timeout(timeout_seconds)?;
    let interface = select_interface(interface_id).await?;
    state.ensure_current(generation)?;

    validate_credentials(target_ssid.as_bytes(), target_password.as_bytes())
        .map_err(SmartConfigError::to_onboarding_error)?;
    let program = dialect
        .encode(target_ssid.as_bytes(), target_password.as_bytes(), bssid)
        .map_err(SmartConfigError::to_onboarding_error)?;
    let mut sink = UdpDatagramSink::bind(&interface, program.send_port)
        .await
        .map_err(SmartConfigError::to_onboarding_error)?;
    let ack_socket = bind_ack_listener(&interface, &program.ack_layout)
        .await
        .map_err(SmartConfigError::to_onboarding_error)?;

    let sender = run_send_schedule(
        state,
        generation,
        &program,
        &mut sink,
        DATAGRAM_INTERVAL,
        usize::MAX,
    );
    let listener = wait_for_smartconfig_ack(
        &ack_socket,
        state,
        generation,
        &program.ack_layout,
        setup_code.sta_mac(),
        wait_duration,
    );
    pin_mut!(sender, listener);
    let ack = match select(listener, sender).await {
        Either::Left((ack, _sender)) => ack.map_err(SmartConfigError::to_onboarding_error)?,
        Either::Right((sender_result, _listener)) => {
            sender_result.map_err(SmartConfigError::to_onboarding_error)?;
            return Err(WifiOnboardingErrorDto::internal());
        }
    };
    state.ensure_current(generation)?;
    state.set_phase(generation, WifiOnboardingPhase::WaitingForDeviceNetwork)?;

    let endpoint_host = ack.sta_ipv4.to_string();
    let endpoint_key = format!("{endpoint_host}:{DEVICE_TCP_PORT}");
    let endpoint = WifiConnectRequest::new(endpoint_host, DEVICE_TCP_PORT);
    let connect_deadline = Instant::now() + TCP_WAIT;
    let device_session_id = loop {
        state.ensure_current(generation)?;
        match desktop_wifi
            .connect_smartconfig(app.clone(), endpoint.clone(), &setup_code)
            .await
        {
            Ok((_connected, device_session_id)) => break device_session_id,
            Err(SetupAuthConnectError::Connection(_)) if Instant::now() < connect_deadline => {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            Err(error) => return Err(setup_connect_error(error)),
        }
    };
    if let Err(error) = state
        .set_device_session(generation, device_session_id)
        .and_then(|()| state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry))
    {
        let _ = desktop_wifi.disconnect(app, &endpoint_key).await;
        return Err(error);
    }

    Ok(WifiOnboardingStartResultDto {
        generation,
        method: WifiOnboardingMethod::Smartconfig,
        endpoint: crate::wifi_onboarding::WifiOnboardingEndpointDto {
            host: ack.sta_ipv4.to_string(),
            port: DEVICE_TCP_PORT,
        },
        device_session_id,
        device_display_name: device_display_name(ack.sta_mac),
    })
}

fn setup_connect_error(error: SetupAuthConnectError) -> WifiOnboardingErrorDto {
    match error {
        SetupAuthConnectError::Connection(_) => WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::DeviceNetworkUnreachable,
            None,
            true,
        ),
        SetupAuthConnectError::SetupCodeInvalid => WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::SetupCodeInvalid,
            Some(WifiOnboardingErrorField::SetupCode),
            true,
        ),
        SetupAuthConnectError::SetupCodeLocked => WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::SetupCodeInvalid,
            Some(WifiOnboardingErrorField::SetupCode),
            false,
        ),
        SetupAuthConnectError::Protocol => WifiOnboardingErrorDto::internal(),
    }
}

async fn select_interface(
    interface_id: Option<&str>,
) -> Result<Ipv4Interface, WifiOnboardingErrorDto> {
    let interfaces = tokio::task::spawn_blocking(network_interfaces::enumerate_ipv4_interfaces)
        .await
        .map_err(|_| WifiOnboardingErrorDto::internal())?
        .map_err(|_| interface_unavailable())?;
    let interfaces = interfaces
        .into_iter()
        .filter(network_interfaces::supports_smartconfig_broadcast)
        .collect::<Vec<_>>();
    let selected = if let Some(interface_id) = interface_id {
        network_interfaces::select_active_interface(&interfaces, interface_id)
            .map_err(|_| interface_unavailable())?
    } else {
        interfaces
            .iter()
            .find(|interface| interface.is_default)
            .or_else(|| interfaces.first())
            .ok_or_else(interface_unavailable)?
    };
    Ok(selected.clone())
}

fn interface_unavailable() -> WifiOnboardingErrorDto {
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::InterfaceUnavailable,
        Some(WifiOnboardingErrorField::Interface),
        true,
    )
}

fn parse_timeout(timeout_seconds: Option<u16>) -> Result<Duration, WifiOnboardingErrorDto> {
    match timeout_seconds {
        None => Ok(DEFAULT_TIMEOUT),
        Some(seconds) if (MIN_TIMEOUT_SECONDS..=MAX_TIMEOUT_SECONDS).contains(&seconds) => {
            Ok(Duration::from_secs(u64::from(seconds)))
        }
        Some(_) => Err(WifiOnboardingErrorDto::new(
            WifiOnboardingErrorCode::TimedOut,
            Some(WifiOnboardingErrorField::Timeout),
            true,
        )),
    }
}

fn parse_bssid(value: &str) -> Result<[u8; 6], WifiOnboardingErrorDto> {
    let normalized = value.replace([':', '-'], "");
    if normalized.len() != 12 || !normalized.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(invalid_bssid());
    }
    let mut bssid = [0; 6];
    for (index, pair) in normalized.as_bytes().chunks_exact(2).enumerate() {
        let pair = std::str::from_utf8(pair).map_err(|_| invalid_bssid())?;
        bssid[index] = u8::from_str_radix(pair, 16).map_err(|_| invalid_bssid())?;
    }
    validate_sta_mac(bssid).map_err(|_| invalid_bssid())?;
    Ok(bssid)
}

fn invalid_bssid() -> WifiOnboardingErrorDto {
    WifiOnboardingErrorDto::new(
        WifiOnboardingErrorCode::Internal,
        Some(WifiOnboardingErrorField::Bssid),
        true,
    )
}

fn validate_credentials(ssid: &[u8], password: &[u8]) -> Result<(), SmartConfigError> {
    if ssid.is_empty()
        || ssid.len() > SSID_MAX_LEN
        || password.len() > PASSWORD_MAX_LEN
        || std::str::from_utf8(ssid).is_err()
        || std::str::from_utf8(password).is_err()
    {
        return Err(SmartConfigError::CredentialsInvalid);
    }
    Ok(())
}

fn parse_smartconfig_ack(
    packet: &[u8],
    layout: &SmartConfigAckLayout,
    expected_sta_mac: Option<[u8; 6]>,
) -> Result<SmartConfigAck, SmartConfigError> {
    layout.validate()?;
    if packet.len() != layout.packet_length {
        return Err(SmartConfigError::InvalidAckLength);
    }
    let fixed_end = layout.fixed_offset + layout.fixed_bytes.len();
    if packet[layout.fixed_offset..fixed_end] != layout.fixed_bytes {
        return Err(SmartConfigError::InvalidAckSignature);
    }

    let mut sta_mac = [0; 6];
    sta_mac.copy_from_slice(&packet[layout.sta_mac_offset..layout.sta_mac_offset + 6]);
    validate_sta_mac(sta_mac)?;
    if expected_sta_mac.is_some_and(|expected| expected != sta_mac) {
        return Err(SmartConfigError::UnexpectedStaMac);
    }

    let octets = &packet[layout.sta_ipv4_offset..layout.sta_ipv4_offset + 4];
    let sta_ipv4 = Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]);
    validate_sta_ipv4(sta_ipv4)?;
    Ok(SmartConfigAck { sta_mac, sta_ipv4 })
}

fn checked_range(
    offset: usize,
    length: usize,
    packet_length: usize,
) -> Result<(), SmartConfigError> {
    offset
        .checked_add(length)
        .is_some_and(|end| end <= packet_length)
        .then_some(())
        .ok_or(SmartConfigError::InvalidAckLayout)
}

fn validate_sta_mac(sta_mac: [u8; 6]) -> Result<(), SmartConfigError> {
    let all_zero = sta_mac.iter().all(|byte| *byte == 0);
    let all_broadcast = sta_mac.iter().all(|byte| *byte == 0xFF);
    (!all_zero && !all_broadcast && sta_mac[0] & 1 == 0)
        .then_some(())
        .ok_or(SmartConfigError::InvalidStaMac)
}

fn validate_sta_ipv4(address: Ipv4Addr) -> Result<(), SmartConfigError> {
    (!address.is_unspecified()
        && !address.is_loopback()
        && !address.is_multicast()
        && !address.is_broadcast()
        && !address.is_link_local())
    .then_some(())
    .ok_or(SmartConfigError::InvalidStaIpv4)
}

trait DatagramSink: Send {
    fn send<'a>(
        &'a mut self,
        payload: &'a [u8],
    ) -> Pin<Box<dyn Future<Output = io::Result<usize>> + Send + 'a>>;
}

struct UdpDatagramSink {
    socket: UdpSocket,
    destination: SocketAddrV4,
}

impl UdpDatagramSink {
    async fn bind(
        interface: &Ipv4Interface,
        destination_port: u16,
    ) -> Result<Self, SmartConfigError> {
        if destination_port == 0 {
            return Err(SmartConfigError::DatagramIo);
        }
        let socket = UdpSocket::bind(SocketAddrV4::new(interface.address, 0))
            .await
            .map_err(|_| SmartConfigError::DatagramIo)?;
        socket
            .set_broadcast(true)
            .map_err(|_| SmartConfigError::DatagramIo)?;
        Ok(Self {
            socket,
            destination: SocketAddrV4::new(interface.broadcast_address, destination_port),
        })
    }
}

impl DatagramSink for UdpDatagramSink {
    fn send<'a>(
        &'a mut self,
        payload: &'a [u8],
    ) -> Pin<Box<dyn Future<Output = io::Result<usize>> + Send + 'a>> {
        Box::pin(self.socket.send_to(payload, self.destination))
    }
}

async fn run_send_schedule(
    state: &WifiOnboardingState,
    generation: u64,
    program: &SmartConfigProgram,
    sink: &mut dyn DatagramSink,
    interval: Duration,
    max_rounds: usize,
) -> Result<SmartConfigSendSummary, SmartConfigError> {
    if program.datagrams.is_empty() || max_rounds == 0 {
        return Err(SmartConfigError::EmptyProgram);
    }
    let mut datagrams_sent = 0;
    for _ in 0..max_rounds {
        for datagram in &program.datagrams {
            state
                .ensure_current(generation)
                .map_err(|_| SmartConfigError::Cancelled)?;
            let payload = datagram.as_bytes();
            if payload.is_empty() {
                return Err(SmartConfigError::EmptyDatagram);
            }
            let sent = sink
                .send(payload)
                .await
                .map_err(|_| SmartConfigError::DatagramIo)?;
            if sent != payload.len() {
                return Err(SmartConfigError::DatagramIo);
            }
            datagrams_sent += 1;
            tokio::time::sleep(interval).await;
        }
        state
            .ensure_current(generation)
            .map_err(|_| SmartConfigError::Cancelled)?;
    }
    Ok(SmartConfigSendSummary {
        datagrams_sent,
        rounds_completed: max_rounds,
    })
}

async fn bind_ack_listener(
    interface: &Ipv4Interface,
    layout: &SmartConfigAckLayout,
) -> Result<UdpSocket, SmartConfigError> {
    layout.validate()?;
    UdpSocket::bind(SocketAddrV4::new(interface.address, layout.udp_port))
        .await
        .map_err(|_| SmartConfigError::DatagramIo)
}

async fn wait_for_smartconfig_ack(
    socket: &UdpSocket,
    state: &WifiOnboardingState,
    generation: u64,
    layout: &SmartConfigAckLayout,
    expected_sta_mac: [u8; 6],
    wait_duration: Duration,
) -> Result<SmartConfigAck, SmartConfigError> {
    layout.validate()?;
    let deadline = Instant::now() + wait_duration;
    let mut packet = [0; MAX_ACK_PACKET_LEN];
    loop {
        state
            .ensure_current(generation)
            .map_err(|_| SmartConfigError::Cancelled)?;
        let now = Instant::now();
        if now >= deadline {
            return Err(SmartConfigError::TimedOut);
        }
        let poll = ACK_POLL_INTERVAL.min(deadline - now);
        let receive = timeout(poll, socket.recv_from(&mut packet)).await;
        let Ok(Ok((length, _source))) = receive else {
            continue;
        };
        if let Ok(ack) = parse_smartconfig_ack(&packet[..length], layout, Some(expected_sta_mac)) {
            return Ok(ack);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi_onboarding::WifiOnboardingMethod;

    fn synthetic_ack_layout() -> SmartConfigAckLayout {
        SmartConfigAckLayout {
            packet_length: 14,
            fixed_offset: 0,
            fixed_bytes: b"TEST".to_vec(),
            sta_mac_offset: 4,
            sta_ipv4_offset: 10,
            udp_port: 19_001,
        }
    }

    fn synthetic_ack() -> [u8; 14] {
        [
            b'T', b'E', b'S', b'T', 0x02, 0x11, 0x22, 0x33, 0x44, 0x55, 192, 168, 3, 27,
        ]
    }

    #[test]
    fn production_has_no_dialect_without_a_local_2939_golden_vector() {
        assert!(!smartconfig_dialect_available());
    }

    #[test]
    fn strict_ack_parser_accepts_the_declared_layout() {
        let ack = parse_smartconfig_ack(
            &synthetic_ack(),
            &synthetic_ack_layout(),
            Some([0x02, 0x11, 0x22, 0x33, 0x44, 0x55]),
        )
        .unwrap();

        assert_eq!(ack.sta_ipv4, Ipv4Addr::new(192, 168, 3, 27));
    }

    #[test]
    fn strict_ack_parser_rejects_a_truncated_packet() {
        assert_eq!(
            parse_smartconfig_ack(&synthetic_ack()[..13], &synthetic_ack_layout(), None),
            Err(SmartConfigError::InvalidAckLength)
        );
    }

    #[test]
    fn strict_ack_parser_rejects_a_spoofed_signature() {
        let mut packet = synthetic_ack();
        packet[0] ^= 0xFF;

        assert_eq!(
            parse_smartconfig_ack(&packet, &synthetic_ack_layout(), None),
            Err(SmartConfigError::InvalidAckSignature)
        );
    }

    #[test]
    fn strict_ack_parser_rejects_an_invalid_ip() {
        let mut packet = synthetic_ack();
        packet[10..14].copy_from_slice(&[0, 0, 0, 0]);

        assert_eq!(
            parse_smartconfig_ack(&packet, &synthetic_ack_layout(), None),
            Err(SmartConfigError::InvalidStaIpv4)
        );
    }

    #[test]
    fn strict_ack_parser_rejects_a_different_sta_mac() {
        assert_eq!(
            parse_smartconfig_ack(
                &synthetic_ack(),
                &synthetic_ack_layout(),
                Some([0x02, 0xAA, 0xBB, 0xCC, 0xDD, 0xEE]),
            ),
            Err(SmartConfigError::UnexpectedStaMac)
        );
    }

    struct CancellingSink<'a> {
        state: &'a WifiOnboardingState,
        generation: u64,
        sends: usize,
    }

    impl DatagramSink for CancellingSink<'_> {
        fn send<'a>(
            &'a mut self,
            payload: &'a [u8],
        ) -> Pin<Box<dyn Future<Output = io::Result<usize>> + Send + 'a>> {
            self.sends += 1;
            let _ = self.state.invalidate(self.generation);
            Box::pin(async move { Ok(payload.len()) })
        }
    }

    struct ShortWriteSink;

    impl DatagramSink for ShortWriteSink {
        fn send<'a>(
            &'a mut self,
            payload: &'a [u8],
        ) -> Pin<Box<dyn Future<Output = io::Result<usize>> + Send + 'a>> {
            Box::pin(async move { Ok(payload.len().saturating_sub(1)) })
        }
    }

    #[test]
    fn cancellation_stops_before_the_next_datagram() {
        tauri::async_runtime::block_on(async {
            let state = WifiOnboardingState::default();
            state.prepare(9, WifiOnboardingMethod::Smartconfig).unwrap();
            let program = SmartConfigProgram {
                datagrams: vec![
                    SmartConfigDatagram::new(vec![1]).unwrap(),
                    SmartConfigDatagram::new(vec![2]).unwrap(),
                ],
                send_port: 19_000,
                ack_layout: synthetic_ack_layout(),
            };
            let mut sink = CancellingSink {
                state: &state,
                generation: 9,
                sends: 0,
            };

            let result = run_send_schedule(&state, 9, &program, &mut sink, Duration::ZERO, 2).await;

            assert_eq!(result, Err(SmartConfigError::Cancelled));
            assert_eq!(sink.sends, 1);
        });
    }

    #[test]
    fn short_datagram_write_is_rejected() {
        tauri::async_runtime::block_on(async {
            let state = WifiOnboardingState::default();
            state
                .prepare(10, WifiOnboardingMethod::Smartconfig)
                .unwrap();
            let program = SmartConfigProgram {
                datagrams: vec![SmartConfigDatagram::new(vec![1, 2]).unwrap()],
                send_port: 19_000,
                ack_layout: synthetic_ack_layout(),
            };

            assert_eq!(
                run_send_schedule(&state, 10, &program, &mut ShortWriteSink, Duration::ZERO, 1)
                    .await,
                Err(SmartConfigError::DatagramIo)
            );
        });
    }

    #[test]
    fn bssid_and_timeout_validation_are_strict() {
        assert_eq!(
            parse_bssid("02:11:22:33:44:55").unwrap(),
            [0x02, 0x11, 0x22, 0x33, 0x44, 0x55]
        );
        assert!(parse_bssid("ff:ff:ff:ff:ff:ff").is_err());
        assert!(parse_timeout(Some(MIN_TIMEOUT_SECONDS - 1)).is_err());
        assert_eq!(parse_timeout(Some(30)).unwrap(), Duration::from_secs(30));
    }
}
