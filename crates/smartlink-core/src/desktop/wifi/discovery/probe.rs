//! 在单个 TCP 端点执行握手和可信设备认证，保留重试之间收到的半帧。

use std::{io, net::SocketAddr, time::Duration};

use smartlink_protocol::{
    common::wifi::envelope::{WifiEnvelopeParser, encode_wifi_envelope},
    common::{CPR_PROFILE_ID, FrameType, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, ProductFrame},
};
use smartlink_storage::{diagnostics, trust};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};
use zeroize::Zeroizing;

use super::{
    super::session::{REQUEST_SEQ_MIN, TCP_CONNECT_TIMEOUT_MS, connected_dto_from_hello_ack},
    WifiConnectedDto, trusted_identity_matches,
};

const TRUSTED_PROBE_RESPONSE_TIMEOUT_MS: u64 = 700;
const LAN_PROBE_HELLO_ATTEMPTS: usize = 3;

#[derive(Debug)]
pub(super) enum LanProbeError {
    ConnectTimeout,
    ConnectFailed,
    Handshake(String),
}

pub(super) async fn probe_presence_device(
    addr: SocketAddr,
) -> Result<WifiConnectedDto, LanProbeError> {
    let mut result = probe_lan_device(addr, Duration::from_millis(TCP_CONNECT_TIMEOUT_MS)).await;
    for attempt in 1..3 {
        // 主动断开后模组还在释放旧 seed，此时新探测可能立即被关闭。
        // 只对保存的端点有限重试，避免瞬时 EOF 让信任卡片停在未在线。
        if result.is_ok() || matches!(result, Err(LanProbeError::ConnectTimeout)) {
            return result;
        }
        diagnostics::event(
            "INFO",
            "telemetry.trusted.presence.retry",
            &format!("endpoint={addr} attempt={attempt} reason=连接暂未就绪，等待设备释放后重试"),
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
        result = probe_lan_device(addr, Duration::from_millis(TCP_CONNECT_TIMEOUT_MS)).await;
    }
    result
}

impl std::fmt::Display for LanProbeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ConnectTimeout => f.write_str("局域网设备建连超时"),
            Self::ConnectFailed => f.write_str("局域网地址没有设备响应"),
            Self::Handshake(reason) => f.write_str(reason),
        }
    }
}

pub(super) async fn probe_lan_device(
    addr: SocketAddr,
    connect_timeout: Duration,
) -> Result<WifiConnectedDto, LanProbeError> {
    probe_lan_device_with_connect(addr, connect_timeout, TcpStream::connect(addr)).await
}

async fn probe_lan_device_with_connect(
    addr: SocketAddr,
    connect_timeout: Duration,
    connect: impl std::future::Future<Output = io::Result<TcpStream>>,
) -> Result<WifiConnectedDto, LanProbeError> {
    let started = std::time::Instant::now();
    let mut stream = timeout(connect_timeout, connect)
        .await
        .map_err(|_| LanProbeError::ConnectTimeout)?
        .map_err(|_| LanProbeError::ConnectFailed)?;
    stream
        .set_nodelay(true)
        .map_err(|_| LanProbeError::ConnectFailed)?;

    let connect_elapsed_ms = started.elapsed().as_millis();
    let result = probe_device_identity(
        &mut stream,
        &addr.to_string(),
        &[CPR_PROFILE_ID, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID],
    )
    .await;
    // 只逐项记录端口已连接的地址；空地址的失败由扫描汇总，避免刷屏。
    match &result {
        Ok(connected) => diagnostics::event(
            "INFO",
            "telemetry.lan.probe.succeeded",
            &format!(
                "endpoint={addr} connect_elapsed_ms={connect_elapsed_ms} total_elapsed_ms={} profile_id={} result=设备识别成功",
                started.elapsed().as_millis(),
                connected.profile_id
            ),
        ),
        Err(reason) => diagnostics::event(
            "WARN",
            "telemetry.lan.probe.handshake_failed",
            &format!(
                "endpoint={addr} connect_elapsed_ms={connect_elapsed_ms} total_elapsed_ms={} reason={reason}",
                started.elapsed().as_millis()
            ),
        ),
    }
    result.map_err(LanProbeError::Handshake)
}

pub(in super::super) fn require_wifi_profile(profile_id: Option<u16>) -> Result<u16, String> {
    match profile_id {
        Some(profile_id @ (CPR_PROFILE_ID | INFUSION_PROFILE_ID | INJECTION_PROFILE_ID)) => {
            Ok(profile_id)
        }
        _ => Err("WiFi 设备缺少有效的协议类型，请重新选择设备".to_string()),
    }
}

pub(in super::super) async fn probe_device_identity(
    stream: &mut TcpStream,
    endpoint: &str,
    profiles: &[u16],
) -> Result<WifiConnectedDto, String> {
    /*
     * 同一台 2939 TCP server 只有一条当前 seed。若 profile 1 探测无响应后先
     * 断开再为 profile 2 重连，第二次 connect 会与设备侧 seed 回收/对账竞争。
     * 和小程序保持一致：在同一 TCP 会话内连续发送各 profile 的 HELLO，设备只应答自己
     * 的 profile。
     */
    let mut parser = WifiEnvelopeParser::new();
    for _ in 0..LAN_PROBE_HELLO_ATTEMPTS {
        for &profile_id in profiles {
            write_probe_frame(stream, profile_id, FrameType::Hello, REQUEST_SEQ_MIN, &[]).await?;
        }
        // TCP 建连可能早于固件登记 SocketSeed；同一连接内重发免认证 Hello，
        // 保留解析器中的半帧，避免断开重连再次撞上连接号回收窗口。
        if let Ok(result) = timeout(
            Duration::from_millis(TRUSTED_PROBE_RESPONSE_TIMEOUT_MS),
            read_probe_hello_ack(stream, endpoint, &mut parser),
        )
        .await
        {
            let connected = result?;
            if !profiles.contains(&connected.profile_id) {
                return Err("WiFi 握手设备协议类型不匹配".to_string());
            }
            return Ok(connected);
        }
    }
    Err("局域网设备握手超时".to_string())
}

pub(super) async fn probe_trusted_device(
    addr: SocketAddr,
    record: &trust::wifi::Record,
    pairing_pin: &str,
    connect_timeout: Duration,
) -> Result<(String, TcpStream, WifiConnectedDto), String> {
    let profile_id = require_wifi_profile(record.profile_id)?;
    let mut stream = timeout(connect_timeout, TcpStream::connect(addr))
        .await
        .map_err(|_| "探测已配网设备超时".to_string())?
        .map_err(|_| "探测地址没有设备响应".to_string())?;
    stream
        .set_nodelay(true)
        .map_err(|_| "无法配置已配网设备探测连接".to_string())?;
    let endpoint = addr.to_string();
    let connected = probe_device_identity(&mut stream, &endpoint, &[profile_id]).await?;
    let profile_id = connected.profile_id;
    if !trusted_identity_matches(record, &connected) {
        return Err("网络地址上的设备与信任记录不匹配".to_string());
    }
    write_probe_frame(
        &mut stream,
        profile_id,
        FrameType::AuthRequest,
        REQUEST_SEQ_MIN + 1,
        pairing_pin.as_bytes(),
    )
    .await?;
    let auth = timeout(
        Duration::from_millis(TRUSTED_PROBE_RESPONSE_TIMEOUT_MS),
        read_probe_response(
            &mut stream,
            profile_id,
            REQUEST_SEQ_MIN + 1,
            FrameType::AuthResult,
            "无法读取已配网设备鉴权响应",
        ),
    )
    .await
    .map_err(|_| "已配网设备鉴权超时".to_string())??;
    probe_wifi_auth_result(auth.payload())?;
    Ok((endpoint, stream, connected))
}

async fn write_probe_frame(
    stream: &mut TcpStream,
    profile_id: u16,
    frame_type: FrameType,
    seq: u8,
    payload: &[u8],
) -> Result<(), String> {
    let mut frame = ProductFrame::new_for_profile(profile_id, frame_type, seq, payload)
        .map_err(|_| "无法创建局域网设备请求".to_string())?;
    let raw = Zeroizing::new(frame.encode());
    let encoded = Zeroizing::new(encode_wifi_envelope(raw.as_slice()));
    frame.zeroize_payload();
    stream
        .write_all(encoded.as_slice())
        .await
        .map_err(|_| "无法发送局域网设备请求".to_string())
}

async fn read_probe_response(
    stream: &mut TcpStream,
    profile_id: u16,
    seq: u8,
    frame_type: FrameType,
    read_error: &str,
) -> Result<ProductFrame, String> {
    let mut parser = WifiEnvelopeParser::new();
    let mut buf = [0u8; 256];
    loop {
        let read_len = stream
            .read(&mut buf)
            .await
            .map_err(|_| read_error.to_string())?;
        if read_len == 0 {
            return Err("局域网设备在响应前关闭了连接".to_string());
        }
        for decoded in parser.push_bytes(&buf[..read_len]) {
            let Ok(frame) = decoded else { continue };
            let Ok(frame) = ProductFrame::try_from(&frame) else {
                continue;
            };
            if frame.profile_id() == profile_id
                && frame.seq() == seq
                && frame.frame_type() == frame_type
            {
                return Ok(frame);
            }
        }
    }
}

async fn read_probe_hello_ack(
    stream: &mut TcpStream,
    endpoint: &str,
    parser: &mut WifiEnvelopeParser,
) -> Result<WifiConnectedDto, String> {
    let mut buf = [0u8; 256];
    loop {
        let read_len = stream
            .read(&mut buf)
            .await
            .map_err(|_| "无法读取已配网设备握手".to_string())?;
        if read_len == 0 {
            return Err("已配网设备在握手前关闭了连接".to_string());
        }
        for decoded in parser.push_bytes(&buf[..read_len]) {
            let Ok(frame) = decoded else { continue };
            let Ok(frame) = ProductFrame::try_from(&frame) else {
                continue;
            };
            if frame.seq() == REQUEST_SEQ_MIN && frame.frame_type() == FrameType::HelloAck {
                return connected_dto_from_hello_ack(endpoint, &frame);
            }
        }
    }
}

fn probe_wifi_auth_result(payload: &[u8]) -> Result<(), String> {
    match payload {
        [0] => Ok(()),
        [2] => Err("WIFI_PAIRING_LOCKED:WiFi 配对暂时锁定".to_string()),
        [1] => Err("WIFI_PAIRING_INVALID:保存的 WiFi PIN 已失效".to_string()),
        [3] => Err("WIFI_PAIRING_REQUIRED:设备仍要求完成 WiFi 配对认证".to_string()),
        _ => Err("WIFI_PAIRING_RESPONSE_INVALID:设备返回了无效的 WiFi 配对结果".to_string()),
    }
}

#[cfg(test)]
mod tests {
    //! 使用回环连接验证设备握手、超时、重试和配对响应。

    use std::net::Ipv4Addr;

    use tokio::net::TcpListener;

    use super::*;

    #[test]
    fn lan_probe_tries_all_profiles_on_one_tcp_connection() {
        for (profile_id, model) in [(1, "TS-3003E"), (2, "TS-1003AH"), (3, "TS-1002CH")] {
            crate::desktop::host::async_runtime::block_on(async {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                    let mut probes = [0u8; 90];
                    socket.read_exact(&mut probes).await.unwrap();

                    let mut parser =
                        smartlink_protocol::common::wifi::envelope::WifiEnvelopeParser::new();
                    let profiles = parser
                        .push_bytes(&probes)
                        .into_iter()
                        .map(|decoded| {
                            let frame = ProductFrame::try_from(&decoded.unwrap()).unwrap();
                            assert_eq!(frame.frame_type(), FrameType::Hello);
                            frame.profile_id()
                        })
                        .collect::<Vec<_>>();
                    assert_eq!(profiles, vec![1, 2, 3]);

                    let mut payload = vec![0, 1, 0, model.len() as u8, 8];
                    payload.extend_from_slice(model.as_bytes());
                    payload.extend_from_slice(b"20260001");
                    let response = ProductFrame::new_for_profile(
                        profile_id,
                        FrameType::HelloAck,
                        REQUEST_SEQ_MIN,
                        &payload,
                    )
                    .unwrap();
                    socket
                        .write_all(
                            &smartlink_protocol::common::wifi::envelope::encode_wifi_envelope(
                                &response.encode(),
                            ),
                        )
                        .await
                        .unwrap();
                });

                let connected = probe_lan_device(addr, Duration::from_secs(1))
                    .await
                    .unwrap();
                assert_eq!(connected.profile_id, profile_id);
                assert_eq!(
                    connected.product_number.as_deref(),
                    Some(format!("{model}20260001").as_str())
                );
                server.await.unwrap();
            });
        }
    }

    #[test]
    fn trusted_presence_recovers_after_device_closes_first_post_disconnect_probe() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (first, _) = listener.accept().await.unwrap();
                drop(first);
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                socket.read_exact(&mut probes).await.unwrap();
                let response = ProductFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(
                        &smartlink_protocol::common::wifi::envelope::encode_wifi_envelope(
                            &response.encode(),
                        ),
                    )
                    .await
                    .unwrap();
            });
            let connected = super::probe_presence_device(addr).await.unwrap();
            assert_eq!(connected.model, "TS-1003AH");
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn lan_probe_waits_for_cold_connection_before_starting_hello_timeout() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                socket.read_exact(&mut probes).await.unwrap();
                let response = ProductFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(
                        &smartlink_protocol::common::wifi::envelope::encode_wifi_envelope(
                            &response.encode(),
                        ),
                    )
                    .await
                    .unwrap();
            });
            let connected = super::probe_lan_device_with_connect(
                addr,
                Duration::from_millis(super::super::TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
                async {
                    // 首次地址解析/重传超过旧的 350 ms，设备仍应被发现。
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    super::TcpStream::connect(addr).await
                },
            )
            .await
            .unwrap();
            assert_eq!(connected.profile_id, INFUSION_PROFILE_ID);
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn lan_probe_retries_lost_hello_and_preserves_split_reply() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                // 每轮包含三个 profile 的 Hello（各 30 字节），应答前必须完整读完。
                let mut probes = [0u8; 90];
                // 模拟模组已接受 TCP，但固件尚未登记 seed，首轮 Hello 丢失。
                socket.read_exact(&mut probes).await.unwrap();
                socket.read_exact(&mut probes).await.unwrap();
                let response = ProductFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                let encoded = smartlink_protocol::common::wifi::envelope::encode_wifi_envelope(
                    &response.encode(),
                );
                socket.write_all(&encoded[..8]).await.unwrap();
                // 半帧跨越下一轮重试边界，必须继续使用同一个解码器。
                socket.read_exact(&mut probes).await.unwrap();
                socket.write_all(&encoded[8..]).await.unwrap();
            });
            let connected = probe_lan_device(addr, Duration::from_secs(1))
                .await
                .unwrap();
            assert_eq!(connected.profile_id, INFUSION_PROFILE_ID);
            assert_eq!(connected.product_number, None);
            server.await.unwrap();
        });
    }

    #[test]
    fn known_pump_profile_retries_hello_on_the_same_socket() {
        crate::desktop::host::async_runtime::block_on(async {
            for profile_id in [
                INFUSION_PROFILE_ID,
                smartlink_protocol::common::INJECTION_PROFILE_ID,
            ] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut hello = [0u8; 30];
                    socket.read_exact(&mut hello).await.unwrap(); // before SocketSeed
                    let first = hello;
                    socket.read_exact(&mut hello).await.unwrap();
                    assert_eq!(hello, first); // same profile and sequence on retry
                    let model = if profile_id == 3 {
                        b"TS-1002CH"
                    } else {
                        b"TS-1003AH"
                    };
                    let mut payload = vec![1, 0, 0, 9, 0];
                    payload.extend_from_slice(model);
                    let response = ProductFrame::new_for_profile(
                        profile_id,
                        FrameType::HelloAck,
                        REQUEST_SEQ_MIN,
                        &payload,
                    )
                    .unwrap();
                    let encoded = encode_wifi_envelope(&response.encode());
                    socket.write_all(&encoded[..8]).await.unwrap();
                    socket.read_exact(&mut hello).await.unwrap();
                    assert_eq!(hello, first);
                    socket.write_all(&encoded[8..]).await.unwrap();
                });
                let mut socket = TcpStream::connect(addr).await.unwrap();
                let connected =
                    probe_device_identity(&mut socket, &addr.to_string(), &[profile_id])
                        .await
                        .unwrap();
                assert_eq!(connected.profile_id, profile_id);
                assert_eq!(
                    connected.model,
                    if profile_id == 3 {
                        "TS-1002CH"
                    } else {
                        "TS-1003AH"
                    }
                );
                server.await.unwrap();
            }
        });
    }

    #[test]
    fn known_profile_rejects_a_different_hello_profile() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut hello = [0u8; 30];
                socket.read_exact(&mut hello).await.unwrap();
                let response = ProductFrame::new_for_profile(
                    INFUSION_PROFILE_ID,
                    FrameType::HelloAck,
                    REQUEST_SEQ_MIN,
                    &[
                        1, 0, 0, 9, 0, b'T', b'S', b'-', b'1', b'0', b'0', b'3', b'A', b'H',
                    ],
                )
                .unwrap();
                socket
                    .write_all(&encode_wifi_envelope(&response.encode()))
                    .await
                    .unwrap();
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let error = probe_device_identity(&mut socket, &addr.to_string(), &[3])
                .await
                .unwrap_err();
            assert_eq!(error, "WiFi 握手设备协议类型不匹配");
            server.await.unwrap();
        });
    }

    #[test]
    fn trusted_wifi_forgets_only_an_explicitly_wrong_pin() {
        assert!(
            probe_wifi_auth_result(&[1])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[2])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[3])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
        assert!(
            !probe_wifi_auth_result(&[])
                .unwrap_err()
                .starts_with("WIFI_PAIRING_INVALID:")
        );
    }

    #[test]
    fn trusted_auth_ignores_a_response_for_another_profile() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                for (profile, payload) in [(1, [1]), (3, [0])] {
                    let frame =
                        ProductFrame::new_for_profile(profile, FrameType::AuthResult, 2, &payload)
                            .unwrap();
                    socket
                        .write_all(&encode_wifi_envelope(&frame.encode()))
                        .await
                        .unwrap();
                }
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let frame = tokio::time::timeout(
                Duration::from_secs(1),
                super::read_probe_response(
                    &mut socket,
                    3,
                    2,
                    FrameType::AuthResult,
                    "test read failed",
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!((frame.profile_id(), frame.payload()), (3, &[0][..]));
            server.await.unwrap();
        });
    }

    #[test]
    fn explicit_profile_does_not_accept_a_different_device() {
        crate::desktop::host::async_runtime::block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 256];
                let mut parser =
                    smartlink_protocol::common::wifi::envelope::WifiEnvelopeParser::new();
                loop {
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0);
                    if let Some(decoded) = parser.push_bytes(&buf[..n]).into_iter().next() {
                        let request = ProductFrame::try_from(&decoded.unwrap()).unwrap();
                        assert_eq!(request.profile_id(), 1);
                        let mut payload = vec![1, 0, 0, 9, 0];
                        payload.extend_from_slice(b"TS-1002CH");
                        let frame = ProductFrame::new_for_profile(
                            3,
                            FrameType::HelloAck,
                            request.seq(),
                            &payload,
                        )
                        .unwrap();
                        socket
                            .write_all(&encode_wifi_envelope(&frame.encode()))
                            .await
                            .unwrap();
                        return;
                    }
                }
            });
            let mut socket = TcpStream::connect(addr).await.unwrap();
            let result = super::probe_device_identity(&mut socket, &addr.to_string(), &[1]).await;
            assert!(result.unwrap_err().contains("协议类型不匹配"));
            server.await.unwrap();
        });
    }

    #[test]
    fn missing_or_invalid_profile_is_rejected_before_connecting() {
        crate::desktop::host::async_runtime::block_on(async {
            for profile_id in [None, Some(0), Some(4)] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let record = trust::wifi::Record {
                    device_id: "TS-1002CH".into(),
                    advertised_name: "TS-1002CH".into(),
                    alias: "test".into(),
                    endpoint: addr.to_string(),
                    product_number: None,
                    profile_id,
                    last_connected_at: String::new(),
                    trusted: true,
                };
                assert!(super::require_wifi_profile(profile_id).is_err());
                let result =
                    super::probe_trusted_device(addr, &record, "123456", Duration::from_secs(1))
                        .await;
                assert!(result.unwrap_err().contains("协议类型"));
                assert!(
                    tokio::time::timeout(Duration::from_millis(30), listener.accept())
                        .await
                        .is_err()
                );
                let wrong_device = WifiConnectedDto {
                    connection_id: "test-connection".into(),
                    model: "TS-1003AH".into(),
                    endpoint: addr.to_string(),
                    protocol_version: "1.0".into(),
                    profile_id: 2,
                    firmware: "1.0.0".into(),
                    product_number: None,
                };
                assert!(!trusted_identity_matches(&record, &wrong_device));
            }
            for profile in [1, 2, 3] {
                assert_eq!(super::require_wifi_profile(Some(profile)).unwrap(), profile);
            }
        });
    }

    #[test]
    fn trusted_explicit_profile_identifies_then_authenticates_each_device_profile() {
        crate::desktop::host::async_runtime::block_on(async {
            for (profile_id, model) in [(1, "TS-3003E"), (3, "TS-1002CH")] {
                let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let addr = listener.local_addr().unwrap();
                let server = tokio::spawn(async move {
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut parser =
                        smartlink_protocol::common::wifi::envelope::WifiEnvelopeParser::new();
                    let mut buf = [0u8; 256];
                    loop {
                        let n = socket.read(&mut buf).await.unwrap();
                        if n == 0 {
                            break;
                        }
                        for decoded in parser.push_bytes(&buf[..n]) {
                            let frame = ProductFrame::try_from(&decoded.unwrap()).unwrap();
                            if frame.profile_id() != profile_id {
                                continue;
                            }
                            let response = match frame.frame_type() {
                                FrameType::Hello => {
                                    let mut payload = vec![1, 0, 0, model.len() as u8, 0];
                                    payload.extend_from_slice(model.as_bytes());
                                    ProductFrame::new_for_profile(
                                        profile_id,
                                        FrameType::HelloAck,
                                        frame.seq(),
                                        &payload,
                                    )
                                    .unwrap()
                                }
                                FrameType::AuthRequest => {
                                    assert_eq!(frame.payload(), b"123456");
                                    ProductFrame::new_for_profile(
                                        profile_id,
                                        FrameType::AuthResult,
                                        frame.seq(),
                                        &[0],
                                    )
                                    .unwrap()
                                }
                                other => panic!("unexpected frame: {other:?}"),
                            };
                            socket
                                .write_all(&encode_wifi_envelope(&response.encode()))
                                .await
                                .unwrap();
                            if frame.frame_type() == FrameType::AuthRequest {
                                return;
                            }
                        }
                    }
                });
                let record = trust::wifi::Record {
                    device_id: model.to_owned(),
                    advertised_name: model.to_owned(),
                    alias: model.to_owned(),
                    endpoint: addr.to_string(),
                    product_number: None,
                    profile_id: Some(profile_id),
                    last_connected_at: String::new(),
                    trusted: true,
                };
                let result =
                    super::probe_trusted_device(addr, &record, "123456", Duration::from_secs(1))
                        .await;
                server.await.unwrap();
                let (_, _, connected) = result.unwrap();
                assert_eq!(connected.profile_id, profile_id);
            }
        });
    }
}
