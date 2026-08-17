//! Ai-WB2-2939 SmartConfig (ESP-Touch V1) encoding, UDP scheduling, ACK
//! validation, and post-provisioning telemetry handoff.

use std::{
    future::Future,
    io,
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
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
use zeroize::{Zeroize, Zeroizing};

use crate::{
    desktop_wifi::{DesktopWifiState, WifiConnectRequest},
    host_wifi,
    network_interfaces::{self, Ipv4Interface},
    wifi_onboarding::{
        WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
        WifiOnboardingMethod, WifiOnboardingNetworkRecovery, WifiOnboardingPhase,
        WifiOnboardingStartResultDto, WifiOnboardingState, device_display_name,
    },
};

const DEVICE_TCP_PORT: u16 = 18_080;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(40);
const MIN_TIMEOUT_SECONDS: u16 = 10;
const MAX_TIMEOUT_SECONDS: u16 = 120;
const TCP_WAIT: Duration = Duration::from_secs(30);
const DATAGRAM_INTERVAL: Duration = Duration::from_millis(8);
const GUIDE_DURATION: Duration = Duration::from_secs(2);
const DATA_DURATION: Duration = Duration::from_secs(4);
const ACK_POLL_INTERVAL: Duration = Duration::from_millis(100);
const MAX_ACK_PACKET_LEN: usize = 512;
const SSID_MAX_LEN: usize = 20;
const PASSWORD_MAX_LEN: usize = 32;
const ESPTOUCH_SEND_PORT: u16 = 7001;
const ESPTOUCH_ACK_PORT: u16 = 18_266;
const ESPTOUCH_ACK_LENGTH: usize = 11;
const ESPTOUCH_EXTRA_LEN: u16 = 40;
const ESPTOUCH_EXTRA_HEAD_LEN: usize = 5;
const ESPTOUCH_GUIDE_LENGTHS: [u16; 4] = [515, 514, 513, 512];
const ESPTOUCH_DATA_GROUP_LEN: usize = 3;
const MAX_DATAGRAM_LEN: usize = ESPTOUCH_GUIDE_LENGTHS[0] as usize;

pub(crate) struct SmartConfigOnboardingRequest<'a> {
    pub generation: u64,
    pub pairing_pin: &'a str,
    pub target_ssid: &'a str,
    pub target_password: &'a str,
    pub bssid: Option<&'a str>,
    pub interface_id: Option<&'a str>,
    pub timeout_seconds: Option<u16>,
}

struct SmartConfigProgram {
    guide_lengths: [u16; 4],
    data_lengths: Zeroizing<Vec<u16>>,
    send_port: u16,
    ack_layout: SmartConfigAckLayout,
}

trait SmartConfigDialect: Send + Sync {
    fn encode(
        &self,
        target_ssid: &[u8],
        password: &[u8],
        bssid: [u8; 6],
        sender_ipv4: Ipv4Addr,
    ) -> Result<SmartConfigProgram, SmartConfigError>;
}

struct EspTouchV1;

static ESPTOUCH_V1: EspTouchV1 = EspTouchV1;

fn validated_2939_dialect() -> &'static dyn SmartConfigDialect {
    &ESPTOUCH_V1
}

impl SmartConfigDialect for EspTouchV1 {
    fn encode(
        &self,
        target_ssid: &[u8],
        password: &[u8],
        bssid: [u8; 6],
        sender_ipv4: Ipv4Addr,
    ) -> Result<SmartConfigProgram, SmartConfigError> {
        validate_credentials(target_ssid, password)?;
        validate_sta_mac(bssid)?;
        validate_sta_ipv4(sender_ipv4)?;

        let total_len = ESPTOUCH_EXTRA_HEAD_LEN
            .checked_add(sender_ipv4.octets().len())
            .and_then(|length| length.checked_add(password.len()))
            .and_then(|length| length.checked_add(target_ssid.len()))
            .and_then(|length| u8::try_from(length).ok())
            .ok_or(SmartConfigError::CredentialsInvalid)?;
        let password_len =
            u8::try_from(password.len()).map_err(|_| SmartConfigError::CredentialsInvalid)?;
        if usize::from(total_len) + bssid.len() - 1 > 127 {
            return Err(SmartConfigError::CredentialsInvalid);
        }
        let mut total_xor = total_len ^ password_len ^ crc8_maxim(target_ssid) ^ crc8_maxim(&bssid);
        let mut data_codes = vec![
            (total_len, 0_u8),
            (password_len, 1),
            (crc8_maxim(target_ssid), 2),
            (crc8_maxim(&bssid), 3),
        ];

        for (offset, value) in sender_ipv4.octets().into_iter().enumerate() {
            total_xor ^= value;
            data_codes.push((
                value,
                u8::try_from(ESPTOUCH_EXTRA_HEAD_LEN + offset)
                    .map_err(|_| SmartConfigError::CredentialsInvalid)?,
            ));
        }
        for (offset, value) in password.iter().copied().enumerate() {
            total_xor ^= value;
            data_codes.push((
                value,
                u8::try_from(ESPTOUCH_EXTRA_HEAD_LEN + 4 + offset)
                    .map_err(|_| SmartConfigError::CredentialsInvalid)?,
            ));
        }
        for (offset, value) in target_ssid.iter().copied().enumerate() {
            total_xor ^= value;
            data_codes.push((
                value,
                u8::try_from(ESPTOUCH_EXTRA_HEAD_LEN + 4 + password.len() + offset)
                    .map_err(|_| SmartConfigError::CredentialsInvalid)?,
            ));
        }
        data_codes.insert(4, (total_xor, 4));

        let mut insert_at = ESPTOUCH_EXTRA_HEAD_LEN;
        for (offset, value) in bssid.into_iter().enumerate() {
            let index = usize::from(total_len) + offset;
            data_codes.insert(insert_at.min(data_codes.len()), (value, index as u8));
            insert_at += 4;
        }

        let data_lengths = data_codes
            .iter()
            .copied()
            .flat_map(|(value, index)| encode_data_code(value, index))
            .collect::<Vec<_>>();
        data_codes.zeroize();
        Ok(SmartConfigProgram {
            guide_lengths: ESPTOUCH_GUIDE_LENGTHS,
            data_lengths: Zeroizing::new(data_lengths),
            send_port: ESPTOUCH_SEND_PORT,
            ack_layout: SmartConfigAckLayout {
                packet_length: ESPTOUCH_ACK_LENGTH,
                fixed_offset: 0,
                fixed_bytes: vec![total_len],
                sta_mac_offset: 1,
                sta_ipv4_offset: 7,
                udp_port: ESPTOUCH_ACK_PORT,
            },
        })
    }
}

fn crc8_maxim(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0_u8, |mut crc, byte| {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0x8C
            } else {
                crc >> 1
            };
        }
        crc
    })
}

fn encode_data_code(value: u8, index: u8) -> [u16; 3] {
    let crc = crc8_maxim(&[value, index]);
    [
        u16::from((crc & 0xF0) | (value >> 4)) + ESPTOUCH_EXTRA_LEN,
        0x100 + u16::from(index) + ESPTOUCH_EXTRA_LEN,
        u16::from((crc << 4) | (value & 0x0F)) + ESPTOUCH_EXTRA_LEN,
    ]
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
    CredentialsInvalid,
    EmptyProgram,
    EmptyDatagram,
    InvalidAckLayout,
    InvalidAckLength,
    InvalidAckSignature,
    InvalidStaMac,
    InvalidStaIpv4,
    Cancelled,
    TimedOut,
    DatagramIo,
}

impl SmartConfigError {
    fn to_onboarding_error(self) -> WifiOnboardingErrorDto {
        match self {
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
            Self::InvalidStaMac => {
                WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::DeviceNotReceived, None, true)
            }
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
        pairing_pin,
        target_ssid,
        target_password,
        bssid,
        interface_id,
        timeout_seconds,
    } = request;
    if pairing_pin.len() != 6 || !pairing_pin.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(WifiOnboardingErrorDto::new(
            crate::wifi_onboarding::WifiOnboardingErrorCode::PairingPinInvalid,
            None,
            true,
        ));
    }
    let dialect = validated_2939_dialect();
    let wait_duration = parse_timeout(timeout_seconds)?;
    let interface = select_interface(interface_id).await?;
    state.ensure_current(generation)?;

    let bssid = match bssid {
        Some(value) => parse_bssid(value)?,
        None => {
            let value = host_wifi::current_wifi_bssid(&app, target_ssid)
                .await
                .map_err(|_| invalid_bssid())?;
            parse_bssid(&value)?
        }
    };
    state.ensure_current(generation)?;

    validate_credentials(target_ssid.as_bytes(), target_password.as_bytes())
        .map_err(SmartConfigError::to_onboarding_error)?;
    let program = dialect
        .encode(
            target_ssid.as_bytes(),
            target_password.as_bytes(),
            bssid,
            interface.address,
        )
        .map_err(SmartConfigError::to_onboarding_error)?;
    let mut sink = UdpDatagramSink::bind(&interface, program.send_port)
        .await
        .map_err(SmartConfigError::to_onboarding_error)?;
    let ack_socket = bind_ack_listener(&program.ack_layout)
        .await
        .map_err(SmartConfigError::to_onboarding_error)?;

    let sender = run_send_schedule(
        state,
        generation,
        &program,
        &mut sink,
        SmartConfigScheduleTiming::production(),
        usize::MAX,
    );
    let listener = wait_for_smartconfig_ack(
        &ack_socket,
        state,
        generation,
        &program.ack_layout,
        &interface,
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
    let endpoint_dto = crate::wifi_onboarding::WifiOnboardingEndpointDto {
        host: endpoint_host.clone(),
        port: DEVICE_TCP_PORT,
    };
    /*
     * 先把即将建立的 TCP 会话登记为当前 generation 的资源。这样取消操作
     * 要么先让 set_resources 失败（尚未连接），要么一定能取得 endpoint 并
     * 在 operation 退出后清理，避免 ACK 到达与结果返回之间泄漏会话。
     */
    state.set_resources(generation, None, endpoint_dto.clone())?;
    state.ensure_current(generation)?;
    let endpoint = WifiConnectRequest::new(
        endpoint_host,
        DEVICE_TCP_PORT,
        Some(pairing_pin.to_string()),
    );
    let connect_deadline = Instant::now() + TCP_WAIT;
    loop {
        state.ensure_current(generation)?;
        match desktop_wifi
            .connect_onboarding(app.clone(), endpoint.clone())
            .await
        {
            Ok(_connected) => break,
            Err(error) if error.contains("次数过多") => {
                return Err(WifiOnboardingErrorDto::new(
                    crate::wifi_onboarding::WifiOnboardingErrorCode::PairingPinLocked,
                    None,
                    true,
                ));
            }
            Err(error)
                if error.contains("配对码")
                    || error.contains("配对认证")
                    || error.contains("PIN") =>
            {
                return Err(WifiOnboardingErrorDto::new(
                    crate::wifi_onboarding::WifiOnboardingErrorCode::PairingPinInvalid,
                    None,
                    true,
                ));
            }
            Err(_) if Instant::now() < connect_deadline => {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            Err(_) => {
                return Err(WifiOnboardingErrorDto::new(
                    WifiOnboardingErrorCode::DeviceNetworkUnreachable,
                    None,
                    true,
                ));
            }
        }
    }
    if let Err(error) = state.set_phase(generation, WifiOnboardingPhase::ConnectingTelemetry) {
        let _ = desktop_wifi.disconnect(app, &endpoint_key).await;
        return Err(error);
    }

    Ok(WifiOnboardingStartResultDto {
        generation,
        method: WifiOnboardingMethod::Smartconfig,
        endpoint: endpoint_dto,
        device_session_id: None,
        device_display_name: device_display_name(ack.sta_mac),
        source_peripheral_id: None,
        network_recovery: WifiOnboardingNetworkRecovery::NotRequired,
    })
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
        WifiOnboardingErrorCode::BssidUnavailable,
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
            destination: SocketAddrV4::new(Ipv4Addr::BROADCAST, destination_port),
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

#[derive(Debug, Clone, Copy)]
struct SmartConfigScheduleTiming {
    datagram_interval: Duration,
    guide_duration: Duration,
    data_duration: Duration,
}

impl SmartConfigScheduleTiming {
    const fn production() -> Self {
        Self {
            datagram_interval: DATAGRAM_INTERVAL,
            guide_duration: GUIDE_DURATION,
            data_duration: DATA_DURATION,
        }
    }
}

async fn send_datagram_length(
    state: &WifiOnboardingState,
    generation: u64,
    sink: &mut dyn DatagramSink,
    payload: &[u8; MAX_DATAGRAM_LEN],
    length: u16,
    interval: Duration,
) -> Result<(), SmartConfigError> {
    state
        .ensure_current(generation)
        .map_err(|_| SmartConfigError::Cancelled)?;
    let length = usize::from(length);
    if length == 0 || length > payload.len() {
        return Err(SmartConfigError::EmptyDatagram);
    }
    let sent = sink
        .send(&payload[..length])
        .await
        .map_err(|_| SmartConfigError::DatagramIo)?;
    if sent != length {
        return Err(SmartConfigError::DatagramIo);
    }
    tokio::time::sleep(interval).await;
    Ok(())
}

async fn run_send_schedule(
    state: &WifiOnboardingState,
    generation: u64,
    program: &SmartConfigProgram,
    sink: &mut dyn DatagramSink,
    timing: SmartConfigScheduleTiming,
    max_cycles: usize,
) -> Result<SmartConfigSendSummary, SmartConfigError> {
    if program.data_lengths.is_empty() || max_cycles == 0 {
        return Err(SmartConfigError::EmptyProgram);
    }
    let payload = [b'1'; MAX_DATAGRAM_LEN];
    let mut datagrams_sent = 0;
    let mut data_index = 0;
    for cycle in 0..max_cycles {
        let guide_deadline = Instant::now() + timing.guide_duration;
        while Instant::now() < guide_deadline {
            for length in program.guide_lengths {
                send_datagram_length(
                    state,
                    generation,
                    sink,
                    &payload,
                    length,
                    timing.datagram_interval,
                )
                .await?;
                datagrams_sent += 1;
            }
        }

        let data_deadline = Instant::now() + timing.data_duration;
        while Instant::now() < data_deadline {
            for _ in 0..ESPTOUCH_DATA_GROUP_LEN {
                let length = program.data_lengths[data_index];
                send_datagram_length(
                    state,
                    generation,
                    sink,
                    &payload,
                    length,
                    timing.datagram_interval,
                )
                .await?;
                data_index = (data_index + 1) % program.data_lengths.len();
                datagrams_sent += 1;
            }
        }
        state
            .ensure_current(generation)
            .map_err(|_| SmartConfigError::Cancelled)?;
        if cycle + 1 == max_cycles {
            return Ok(SmartConfigSendSummary {
                datagrams_sent,
                rounds_completed: max_cycles,
            });
        }
    }
    unreachable!("non-zero SmartConfig cycle count always returns from the loop")
}

async fn bind_ack_listener(layout: &SmartConfigAckLayout) -> Result<UdpSocket, SmartConfigError> {
    layout.validate()?;
    UdpSocket::bind(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, layout.udp_port))
        .await
        .map_err(|_| SmartConfigError::DatagramIo)
}

async fn wait_for_smartconfig_ack(
    socket: &UdpSocket,
    state: &WifiOnboardingState,
    generation: u64,
    layout: &SmartConfigAckLayout,
    interface: &Ipv4Interface,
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
        let Ok(Ok((length, source))) = receive else {
            continue;
        };
        if let Ok(ack) = parse_smartconfig_ack(&packet[..length], layout)
            && ack_source_matches_interface(source, ack, interface)
        {
            return Ok(ack);
        }
    }
}

fn ack_source_matches_interface(
    source: SocketAddr,
    ack: SmartConfigAck,
    interface: &Ipv4Interface,
) -> bool {
    let SocketAddr::V4(source) = source else {
        return false;
    };
    source.ip() == &ack.sta_ipv4
        && network_interfaces::subnet_overlaps(
            interface.address,
            interface.prefix_length,
            ack.sta_ipv4,
            interface.prefix_length,
        )
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi_onboarding::WifiOnboardingMethod;

    const TEST_BSSID: [u8; 6] = [0x02, 0x11, 0x22, 0x33, 0x44, 0x55];
    const TEST_IPV4: Ipv4Addr = Ipv4Addr::new(192, 168, 1, 20);

    fn test_program() -> SmartConfigProgram {
        ESPTOUCH_V1
            .encode(b"TSYD", b"12345678", TEST_BSSID, TEST_IPV4)
            .unwrap()
    }

    fn standard_ack() -> [u8; ESPTOUCH_ACK_LENGTH] {
        [21, 0x02, 0x11, 0x22, 0x33, 0x44, 0x55, 192, 168, 3, 27]
    }

    #[test]
    fn production_uses_esptouch_v1() {
        let program = test_program();
        assert_eq!(program.guide_lengths, [515, 514, 513, 512]);
        assert_eq!(program.send_port, 7001);
        assert_eq!(program.ack_layout.udp_port, 18_266);
    }

    #[test]
    fn crc8_maxim_matches_the_standard_check_vector() {
        assert_eq!(crc8_maxim(b"123456789"), 0xA1);
    }

    #[test]
    fn esptouch_v1_matches_the_official_generator_vector() {
        let program = test_program();
        assert_eq!(
            program.data_lengths.as_slice(),
            &[
                57, 296, 93, 72, 297, 176, 162, 298, 67, 69, 299, 46, 152, 300, 199, 88, 317, 90,
                180, 301, 216, 114, 302, 128, 104, 303, 153, 137, 318, 169, 57, 304, 124, 155, 305,
                121, 235, 306, 74, 106, 319, 266, 123, 307, 171, 219, 308, 124, 75, 309, 285, 75,
                320, 155, 187, 310, 174, 43, 311, 79, 235, 312, 144, 204, 321, 60, 173, 313, 284,
                45, 314, 91, 221, 315, 209, 141, 322, 221, 124, 316, 236,
            ]
        );
        assert_eq!(program.ack_layout.fixed_bytes, [21]);
    }

    #[test]
    fn strict_ack_parser_accepts_the_declared_layout() {
        let ack = parse_smartconfig_ack(&standard_ack(), &test_program().ack_layout).unwrap();

        assert_eq!(ack.sta_ipv4, Ipv4Addr::new(192, 168, 3, 27));
    }

    #[test]
    fn strict_ack_parser_rejects_a_truncated_packet() {
        assert_eq!(
            parse_smartconfig_ack(&standard_ack()[..10], &test_program().ack_layout),
            Err(SmartConfigError::InvalidAckLength)
        );
    }

    #[test]
    fn strict_ack_parser_rejects_a_spoofed_signature() {
        let mut packet = standard_ack();
        packet[0] ^= 0xFF;

        assert_eq!(
            parse_smartconfig_ack(&packet, &test_program().ack_layout),
            Err(SmartConfigError::InvalidAckSignature)
        );
    }

    #[test]
    fn strict_ack_parser_rejects_an_invalid_ip() {
        let mut packet = standard_ack();
        packet[7..11].copy_from_slice(&[0, 0, 0, 0]);

        assert_eq!(
            parse_smartconfig_ack(&packet, &test_program().ack_layout),
            Err(SmartConfigError::InvalidStaIpv4)
        );
    }

    #[test]
    fn ack_source_must_match_the_reported_ip_and_selected_subnet() {
        let ack = parse_smartconfig_ack(&standard_ack(), &test_program().ack_layout).unwrap();
        let interface = Ipv4Interface {
            id: "en0|192.168.3.10".to_string(),
            name: "en0".to_string(),
            address: Ipv4Addr::new(192, 168, 3, 10),
            prefix_length: 24,
            broadcast_address: Ipv4Addr::new(192, 168, 3, 255),
            is_default: true,
        };

        assert!(ack_source_matches_interface(
            "192.168.3.27:18266".parse().unwrap(),
            ack,
            &interface,
        ));
        assert!(!ack_source_matches_interface(
            "192.168.3.28:18266".parse().unwrap(),
            ack,
            &interface,
        ));
        assert!(!ack_source_matches_interface(
            "10.0.0.27:18266".parse().unwrap(),
            ack,
            &interface,
        ));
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
            let program = test_program();
            let mut sink = CancellingSink {
                state: &state,
                generation: 9,
                sends: 0,
            };

            let result = run_send_schedule(
                &state,
                9,
                &program,
                &mut sink,
                SmartConfigScheduleTiming {
                    datagram_interval: Duration::ZERO,
                    guide_duration: Duration::from_secs(1),
                    data_duration: Duration::ZERO,
                },
                1,
            )
            .await;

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
            let program = test_program();

            assert_eq!(
                run_send_schedule(
                    &state,
                    10,
                    &program,
                    &mut ShortWriteSink,
                    SmartConfigScheduleTiming {
                        datagram_interval: Duration::ZERO,
                        guide_duration: Duration::from_secs(1),
                        data_duration: Duration::ZERO,
                    },
                    1,
                )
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
