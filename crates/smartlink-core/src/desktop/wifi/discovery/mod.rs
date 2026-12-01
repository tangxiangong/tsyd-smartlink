//! 发现局域网设备，探测已信任设备是否在线，并为重连寻找匹配的设备地址。

mod probe;

use std::{
    collections::{HashMap, HashSet},
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

use futures::{StreamExt, stream};
use smartlink_storage::{diagnostics, trust};
use tokio::net::TcpStream;

use crate::host::interfaces::Ipv4Interface;

use super::{
    DesktopWifiState, LanWifiDeviceDto, WifiConnectedDto, session::TCP_CONNECT_TIMEOUT_MS,
};
use probe::{LanProbeError, probe_lan_device, probe_presence_device, probe_trusted_device};
pub(super) use probe::{probe_device_identity, require_wifi_profile};

// 扫描也需要等待首次地址解析及 TCP 重传，建连预算与直接连接保持一致。
const TRUSTED_PROBE_CONNECT_TIMEOUT_MS: u64 = TCP_CONNECT_TIMEOUT_MS;
const TRUSTED_PROBE_CONCURRENCY: usize = 32;
const DEVICE_TCP_PORT: u16 = 18_080;

/// 无编号设备更换 DHCP 地址后，无法通过身份重新定位。
/// 在线探测与可信重连应先尝试配对时保存的端点。
fn trusted_presence_saved_endpoint(record: &trust::wifi::Record) -> Option<SocketAddr> {
    record.endpoint.parse().ok()
}

pub async fn wifi_scan_lan(
    state: &DesktopWifiState,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<LanWifiDeviceDto>, String> {
    diagnostics::operation("wifi_scan_lan", diagnostic_context, false, async {

    // 2939 只有一个活动客户端；发现、在线探测与连接必须共用生命周期锁。
    let _lifecycle = state.lifecycle.lock().await;
    let interfaces =
        tokio::task::spawn_blocking(crate::host::interfaces::enumerate_ipv4_interfaces)
            .await
            .map_err(|_| "无法枚举当前局域网".to_string())??;
    let active_endpoints = state.active_devices().await;
    let candidates: Vec<_> = lan_discovery_candidates(&interfaces, DEVICE_TCP_PORT, None)
        .into_iter()
        .filter(|candidate| !active_endpoints.contains_key(&candidate.to_string()))
        .collect();
    let trusted = trust::wifi::Store::in_app_data()?.list_trusted()?;
    diagnostics::event(
        "INFO",
        "telemetry.lan.discovery.started",
        &format!(
            "candidates={} connect_timeout_ms={TRUSTED_PROBE_CONNECT_TIMEOUT_MS}",
            candidates.len()
        ),
    );

    let mut probes = stream::iter(candidates)
        .map(|candidate| async move {
            probe_lan_device(
                candidate,
                Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
            )
            .await
        })
        .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
    let mut discovered = HashMap::new();
    let mut connect_timeouts = 0;
    let mut connect_failures = 0;
    let mut handshake_failures = 0;
    while let Some(result) = probes.next().await {
        let connected = match result {
            Ok(connected) => connected,
            Err(LanProbeError::ConnectTimeout) => {
                connect_timeouts += 1;
                continue;
            }
            Err(LanProbeError::ConnectFailed) => {
                connect_failures += 1;
                continue;
            }
            Err(LanProbeError::Handshake(_)) => {
                handshake_failures += 1;
                continue;
            }
        };
        let device = lan_device_from_probe(connected, &trusted);
        discovered.insert(device.device_id.clone(), device);
    }
    let mut devices: Vec<_> = discovered.into_values().collect();
    devices.sort_by(|left, right| left.device_id.cmp(&right.device_id));
    diagnostics::event(
        "INFO",
        "telemetry.lan.discovery.finished",
        &format!(
            "devices={} connect_timeouts={connect_timeouts} connect_failures={connect_failures} handshake_failures={handshake_failures}",
            devices.len()
        ),
    );
    Ok(devices)
    }).await
}

/// 为概览卡片探测可信设备。先探测保存的地址，再尝试根据设备编号定位移动过的设备。
pub async fn wifi_trusted_presence(
    state: &DesktopWifiState,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<Vec<String>, String> {
    diagnostics::operation("wifi_trusted_presence", diagnostic_context, true, async {
        let _lifecycle = state.lifecycle.lock().await;
        let trusted = trust::wifi::Store::in_app_data()?.list_trusted()?;
        let total = trusted.len();
        let active_endpoints = state.active_devices().await;
        // 保存地址的探测预算与可信重连相同。全网扫描使用更短的预算以快速跳过空地址。
        let mut reachable: Vec<String> = trusted
            .iter()
            .filter(|record| {
                record.product_number.is_some()
                    && active_endpoints
                        .values()
                        .any(|device| trusted_identity_matches(record, device))
            })
            .map(|record| record.device_id.clone())
            .collect();
        let pending: Vec<_> = trusted
            .iter()
            .filter(|record| {
                !active_endpoints.contains_key(&record.endpoint)
                    && !reachable.contains(&record.device_id)
            })
            .cloned()
            .collect();
        let mut probes = stream::iter(pending)
            .map(|record| async move {
                let Some(addr) = trusted_presence_saved_endpoint(&record) else {
                    diagnostics::event(
                        "INFO",
                        "telemetry.trusted.presence.unreachable",
                        &format!(
                            "device_id={} endpoint={} reason=invalid saved endpoint",
                            record.device_id, record.endpoint
                        ),
                    );
                    return None;
                };
                match probe_presence_device(addr).await {
                    Ok(connected) if trusted_identity_matches(&record, &connected) => {
                        Some(record.device_id)
                    }
                    Ok(_) => {
                        diagnostics::event(
                            "WARN",
                            "telemetry.trusted.presence.identity_mismatch",
                            &format!(
                                "device_id={} endpoint={}",
                                record.device_id, record.endpoint
                            ),
                        );
                        None
                    }
                    Err(error) => {
                        diagnostics::event(
                            "INFO",
                            "telemetry.trusted.presence.unreachable",
                            &format!(
                                "device_id={} endpoint={} reason={error}",
                                record.device_id, record.endpoint
                            ),
                        );
                        None
                    }
                }
            })
            .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
        while let Some(result) = probes.next().await {
            if let Some(device_id) = result {
                reachable.push(device_id);
            }
        }

        // 与可信重连保持一致，先按保存地址探测，再扫描网段中有编号的设备。
        let missing_numbered: Vec<_> = trusted
            .iter()
            .filter(|record| {
                record
                    .product_number
                    .as_deref()
                    .is_some_and(|number| !number.is_empty())
                    && !reachable.contains(&record.device_id)
            })
            .collect();
        if !missing_numbered.is_empty() {
            let interfaces =
                tokio::task::spawn_blocking(crate::host::interfaces::enumerate_ipv4_interfaces)
                    .await
                    .map_err(|_| "无法枚举当前局域网".to_string())??;
            let candidates = lan_discovery_candidates(&interfaces, DEVICE_TCP_PORT, None)
                .into_iter()
                .filter(|candidate| !active_endpoints.contains_key(&candidate.to_string()));
            let mut sweep = stream::iter(candidates)
                .map(|candidate| async move {
                    probe_lan_device(
                        candidate,
                        Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
                    )
                    .await
                    .ok()
                })
                .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
            while let Some(result) = sweep.next().await {
                let Some(connected) = result else { continue };
                for record in &missing_numbered {
                    if trusted_identity_matches(record, &connected)
                        && !reachable.contains(&record.device_id)
                    {
                        reachable.push(record.device_id.clone());
                    }
                }
            }
        }

        reachable.sort();
        diagnostics::event(
            "INFO",
            "telemetry.trusted.presence.finished",
            &format!("trusted={total} reachable={}", reachable.len()),
        );
        Ok(reachable)
    })
    .await
}

pub(super) async fn discover_trusted_device(
    record: &trust::wifi::Record,
    pairing_pin: &str,
    active: &HashMap<String, WifiConnectedDto>,
) -> Result<(String, TcpStream, WifiConnectedDto), String> {
    require_wifi_profile(record.profile_id)?;
    let saved_addr: SocketAddr = record
        .endpoint
        .parse()
        .map_err(|_| "已配网设备保存的网络地址无效".to_string())?;
    if !active.contains_key(&record.endpoint) {
        match probe_trusted_device(
            saved_addr,
            record,
            pairing_pin,
            Duration::from_millis(TCP_CONNECT_TIMEOUT_MS),
        )
        .await
        {
            Ok(discovered) => return Ok(discovered),
            Err(error) if error.starts_with("WIFI_PAIRING_") => return Err(error),
            Err(_) => {}
        }
    }

    if record.product_number.is_none() {
        return Err("无法连接已配网设备；该设备没有可用于局域网重新发现的编号".to_string());
    }
    let interfaces =
        tokio::task::spawn_blocking(crate::host::interfaces::enumerate_ipv4_interfaces)
            .await
            .map_err(|_| "无法枚举当前局域网".to_string())??;
    let saved_ip = match saved_addr.ip() {
        std::net::IpAddr::V4(ip) => Some(ip),
        std::net::IpAddr::V6(_) => None,
    };
    let candidates = lan_discovery_candidates(&interfaces, saved_addr.port(), saved_ip);
    diagnostics::event(
        "INFO",
        "telemetry.trusted.discovery.started",
        &format!(
            "device_id={} candidates={}",
            record.device_id,
            candidates.len()
        ),
    );
    let record = Arc::new(record.clone());
    let mut probes = stream::iter(
        candidates
            .into_iter()
            .filter(|addr| !active.contains_key(&addr.to_string())),
    )
    .map(|candidate| {
        let record = Arc::clone(&record);
        async move {
            probe_trusted_device(
                candidate,
                &record,
                pairing_pin,
                Duration::from_millis(TRUSTED_PROBE_CONNECT_TIMEOUT_MS),
            )
            .await
        }
    })
    .buffer_unordered(TRUSTED_PROBE_CONCURRENCY);
    let mut pairing_error = None;
    while let Some(result) = probes.next().await {
        match result {
            Ok(discovered) => return Ok(discovered),
            Err(error) if error.starts_with("WIFI_PAIRING_") => {
                pairing_error = Some(error);
            }
            Err(_) => {}
        }
    }
    if let Some(error) = pairing_error {
        return Err(error);
    }
    Err("找不到已配网设备；请确认电脑和设备位于同一局域网".to_string())
}

pub(super) fn trusted_identity_matches(
    record: &trust::wifi::Record,
    connected: &WifiConnectedDto,
) -> bool {
    if require_wifi_profile(record.profile_id).ok() != Some(connected.profile_id) {
        return false;
    }
    match record.product_number.as_deref() {
        Some(expected) => connected.product_number.as_deref() == Some(expected),
        None => connected.product_number.is_none() && connected.endpoint == record.endpoint,
    }
}

fn lan_device_from_probe(
    connected: WifiConnectedDto,
    trusted: &[trust::wifi::Record],
) -> LanWifiDeviceDto {
    let product_number = connected
        .product_number
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let trusted_record = match product_number {
        Some(product_number) => trusted.iter().find(|record| {
            record
                .profile_id
                .is_none_or(|profile| profile == connected.profile_id)
                && (record.product_number.as_deref() == Some(product_number)
                    || (record.product_number.is_none() && record.device_id == product_number))
        }),
        /* DHCP endpoint 不是设备身份；无编号设备必须重新 PIN 鉴权。 */
        None => None,
    };
    let device_id = product_number
        .map(str::to_string)
        .or_else(|| trusted_record.map(|record| record.device_id.clone()))
        .unwrap_or_else(|| connected.endpoint.clone());
    let advertised_name = trusted_record
        .map(|record| record.advertised_name.clone())
        .or_else(|| product_number.map(str::to_string))
        .unwrap_or_else(|| connected.model.clone());

    LanWifiDeviceDto {
        device_id,
        advertised_name,
        endpoint: connected.endpoint,
        product_number: connected.product_number,
        model: connected.model,
        firmware: connected.firmware,
        profile_id: connected.profile_id,
        trusted: trusted_record.is_some(),
        alias: trusted_record.map(|record| record.alias.clone()),
    }
}

fn lan_discovery_candidates(
    interfaces: &[Ipv4Interface],
    port: u16,
    excluded_ip: Option<Ipv4Addr>,
) -> Vec<SocketAddr> {
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    let mut ordered: Vec<_> = interfaces
        .iter()
        .filter(|interface| crate::host::interfaces::supports_directed_broadcast(interface))
        .collect();
    ordered.sort_by_key(|interface| !interface.is_default);
    for interface in ordered {
        let scan_prefix = interface.prefix_length.max(24);
        if scan_prefix > 30 {
            continue;
        }
        let mask = u32::MAX << (32 - scan_prefix);
        let network = u32::from(interface.address) & mask;
        let broadcast = network | !mask;
        for raw in network.saturating_add(1)..broadcast {
            let ip = Ipv4Addr::from(raw);
            if ip == interface.address || excluded_ip == Some(ip) {
                continue;
            }
            let candidate = SocketAddr::from((ip, port));
            if seen.insert(candidate) {
                candidates.push(candidate);
            }
        }
    }
    candidates
}

#[cfg(test)]
mod tests {
    //! 验证网段扫描范围、保存的端点和信任记录匹配。

    use super::*;

    #[test]
    fn lan_discovery_excludes_tunnels_and_link_local_interfaces() {
        let interfaces = [
            Ipv4Interface {
                id: "utun7|198.18.0.1".into(),
                name: "utun7".into(),
                address: Ipv4Addr::new(198, 18, 0, 1),
                prefix_length: 16,
                broadcast_address: Ipv4Addr::new(198, 18, 255, 255),
                is_default: true,
            },
            Ipv4Interface {
                id: "en1|169.254.1.2".into(),
                name: "en1".into(),
                address: Ipv4Addr::new(169, 254, 1, 2),
                prefix_length: 16,
                broadcast_address: Ipv4Addr::new(169, 254, 255, 255),
                is_default: false,
            },
            Ipv4Interface {
                id: "en0|192.168.1.10".into(),
                name: "en0".into(),
                address: Ipv4Addr::new(192, 168, 1, 10),
                prefix_length: 24,
                broadcast_address: Ipv4Addr::new(192, 168, 1, 255),
                is_default: false,
            },
        ];
        let candidates = lan_discovery_candidates(&interfaces, 18080, None);
        assert_eq!(candidates.len(), 253);
        assert!(candidates.contains(&"192.168.1.121:18080".parse().unwrap()));
        assert!(candidates.iter().all(|addr| match addr.ip() {
            std::net::IpAddr::V4(ip) => ip.octets()[..3] == [192, 168, 1],
            _ => false,
        }));
    }

    #[test]
    fn trusted_discovery_scans_only_the_local_24_on_a_wide_network() {
        let interface = Ipv4Interface {
            id: "en0|10.8.4.20".to_string(),
            name: "en0".to_string(),
            address: Ipv4Addr::new(10, 8, 4, 20),
            prefix_length: 16,
            broadcast_address: Ipv4Addr::new(10, 8, 255, 255),
            is_default: true,
        };
        let saved = SocketAddr::from((Ipv4Addr::new(10, 8, 4, 44), 18_080));

        let candidates = lan_discovery_candidates(
            std::slice::from_ref(&interface),
            18_080,
            match saved.ip() {
                std::net::IpAddr::V4(ip) => Some(ip),
                std::net::IpAddr::V6(_) => None,
            },
        );

        assert_eq!(
            (
                candidates.len(),
                candidates.iter().all(|candidate| match candidate.ip() {
                    std::net::IpAddr::V4(ip) => ip.octets()[..3] == [10, 8, 4],
                    std::net::IpAddr::V6(_) => false,
                }),
                candidates.contains(&saved),
                candidates.contains(&SocketAddr::from((interface.address, 18_080))),
            ),
            (252, true, false, false)
        );
    }

    #[test]
    fn trusted_identity_rejects_a_different_product_number() {
        let record = trust::wifi::Record {
            device_id: "TS-3003E00000001".to_string(),
            advertised_name: "TS-3003E00000001".to_string(),
            alias: "急救室设备".to_string(),
            endpoint: "192.168.4.44:18080".to_string(),
            product_number: Some("TS-3003E00000001".to_string()),
            profile_id: Some(1),
            last_connected_at: "2026-08-15T15:30:00.000Z".to_string(),
            trusted: true,
        };
        let connected = WifiConnectedDto {
            connection_id: "test-connection".into(),
            model: "TS-3003E".to_string(),
            endpoint: "192.168.4.91:18080".to_string(),
            protocol_version: "1.0".to_string(),
            profile_id: 1,
            firmware: "1.0.0".to_string(),
            product_number: Some("TS-3003E00000002".to_string()),
        };

        assert!(!trusted_identity_matches(&record, &connected));
    }

    #[test]
    fn unnumbered_trusted_presence_probes_the_saved_endpoint() {
        let record = trust::wifi::Record {
            device_id: "192.168.1.181:18080".to_string(),
            advertised_name: "TS-3003E".to_string(),
            alias: "Training Room".to_string(),
            endpoint: "192.168.1.181:18080".to_string(),
            product_number: None,
            profile_id: Some(1),
            last_connected_at: "2026-08-25T07:08:27.011Z".to_string(),
            trusted: true,
        };
        let connected = WifiConnectedDto {
            connection_id: "test-connection".into(),
            model: "TS-3003E".to_string(),
            endpoint: record.endpoint.clone(),
            protocol_version: "1.0".to_string(),
            profile_id: 1,
            firmware: "1.0.0".to_string(),
            product_number: None,
        };

        assert_eq!(
            trusted_presence_saved_endpoint(&record),
            Some("192.168.1.181:18080".parse().unwrap())
        );
        assert!(trusted_identity_matches(&record, &connected));
    }

    #[test]
    fn lan_scan_does_not_inherit_trust_for_unnumbered_device_by_endpoint() {
        let trusted = vec![trust::wifi::Record {
            device_id: "TSYD Device 01".to_string(),
            advertised_name: "TSYD Device 01".to_string(),
            alias: "Training Room".to_string(),
            endpoint: "172.20.10.3:18080".to_string(),
            product_number: None,
            profile_id: Some(2),
            last_connected_at: "2026-08-22T00:00:00Z".to_string(),
            trusted: true,
        }];
        let device = lan_device_from_probe(
            WifiConnectedDto {
                connection_id: "test-connection".into(),
                model: "TS-3003E".to_string(),
                endpoint: "172.20.10.3:18080".to_string(),
                protocol_version: "V1.0".to_string(),
                profile_id: 2,
                firmware: "V1.0.0".to_string(),
                product_number: None,
            },
            &trusted,
        );

        assert_eq!(device.device_id, "172.20.10.3:18080");
        assert_eq!(device.advertised_name, "TS-3003E");
        assert!(device.alias.is_none());
        assert!(!device.trusted);
    }

    #[test]
    fn lan_scan_keeps_unnumbered_untrusted_device_by_endpoint() {
        let device = lan_device_from_probe(
            WifiConnectedDto {
                connection_id: "test-connection".into(),
                model: "TS-1003BH".to_string(),
                endpoint: "192.168.1.25:18080".to_string(),
                protocol_version: "V1.0".to_string(),
                profile_id: 2,
                firmware: "V1.0.0".to_string(),
                product_number: None,
            },
            &[],
        );

        assert_eq!(device.device_id, "192.168.1.25:18080");
        assert_eq!(device.advertised_name, "TS-1003BH");
        assert_eq!(device.model, "TS-1003BH");
        assert!(!device.trusted);
        assert!(device.alias.is_none());
    }
}
