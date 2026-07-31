//! IPv4 interface discovery and address calculations for WiFi onboarding.
//!
//! SmartConfig must bind an explicitly selected active interface. This module
//! keeps platform discovery separate from the sender so interface selection and
//! broadcast calculation remain testable without emitting any packets.

use std::{
    net::Ipv4Addr,
    process::{Command, Output},
};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkInterfaceKind {
    Wifi,
    Ethernet,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ipv4InterfaceDto {
    pub id: String,
    pub name: String,
    pub kind: NetworkInterfaceKind,
    pub ipv4: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ipv4Interface {
    pub id: String,
    pub name: String,
    pub address: Ipv4Addr,
    pub prefix_length: u8,
    pub broadcast_address: Ipv4Addr,
    pub is_default: bool,
}

impl From<Ipv4Interface> for Ipv4InterfaceDto {
    fn from(value: Ipv4Interface) -> Self {
        Self {
            id: value.id,
            kind: interface_kind(&value.name),
            name: value.name,
            ipv4: value.address.to_string(),
            is_default: value.is_default,
        }
    }
}

fn interface_kind(name: &str) -> NetworkInterfaceKind {
    let normalized = name.to_ascii_lowercase();
    if normalized.starts_with("wl")
        || normalized.starts_with("wi-fi")
        || normalized.starts_with("wifi")
        || normalized == "en0"
    {
        NetworkInterfaceKind::Wifi
    } else if normalized.starts_with("eth")
        || normalized.starts_with("en")
        || normalized.starts_with("ethernet")
    {
        NetworkInterfaceKind::Ethernet
    } else {
        NetworkInterfaceKind::Other
    }
}

pub fn enumerate_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    platform_ipv4_interfaces()
}

pub fn wifi_adapter_available() -> Result<bool, String> {
    platform_wifi_adapter_available()
}

pub fn select_active_interface<'a>(
    interfaces: &'a [Ipv4Interface],
    interface_id: &str,
) -> Result<&'a Ipv4Interface, String> {
    interfaces
        .iter()
        .find(|interface| interface.id == interface_id)
        .ok_or_else(|| "所选网络接口不可用".to_string())
}

pub fn supports_smartconfig_broadcast(interface: &Ipv4Interface) -> bool {
    interface.prefix_length <= 30
        && !interface.address.is_link_local()
        && interface.broadcast_address != interface.address
}

pub fn broadcast_address(address: Ipv4Addr, prefix_length: u8) -> Result<Ipv4Addr, String> {
    let mask = prefix_mask(prefix_length)?;
    let address = u32::from(address);
    Ok(Ipv4Addr::from((address & mask) | !mask))
}

pub fn subnet_overlaps(
    left_address: Ipv4Addr,
    left_prefix: u8,
    right_address: Ipv4Addr,
    right_prefix: u8,
) -> Result<bool, String> {
    let shared_prefix = left_prefix.min(right_prefix);
    let mask = prefix_mask(shared_prefix)?;
    Ok(u32::from(left_address) & mask == u32::from(right_address) & mask)
}

fn prefix_mask(prefix_length: u8) -> Result<u32, String> {
    if prefix_length > 32 {
        return Err("IPv4 前缀长度无效".to_string());
    }
    Ok(if prefix_length == 0 {
        0
    } else {
        u32::MAX << (32 - prefix_length)
    })
}

fn interface(
    name: &str,
    address: Ipv4Addr,
    prefix_length: u8,
    default_name: Option<&str>,
) -> Result<Ipv4Interface, String> {
    if address.is_unspecified()
        || address.is_loopback()
        || address.is_multicast()
        || address.is_broadcast()
    {
        return Err("网络接口没有可用于配网的 IPv4 地址".to_string());
    }
    let broadcast_address = broadcast_address(address, prefix_length)?;
    Ok(Ipv4Interface {
        id: format!("{name}|{address}"),
        name: name.to_string(),
        address,
        prefix_length,
        broadcast_address,
        is_default: default_name.is_some_and(|default| default == name),
    })
}

fn command_output(command: &mut Command, action: &str) -> Result<Output, String> {
    command
        .output()
        .map_err(|_| format!("{action}失败"))
        .and_then(|output| {
            output
                .status
                .success()
                .then_some(output)
                .ok_or_else(|| format!("{action}失败"))
        })
}

fn stdout_text(command: &mut Command, action: &str) -> Result<String, String> {
    let output = command_output(command, action)?;
    String::from_utf8(output.stdout).map_err(|_| format!("{action}返回了无效文本"))
}

#[cfg(target_os = "macos")]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    let default_name = macos_default_interface();
    let text = stdout_text(
        Command::new("/sbin/ifconfig").args(["-a", "inet"]),
        "枚举 macOS IPv4 接口",
    )?;
    parse_macos_ifconfig(&text, default_name.as_deref())
}

#[cfg(target_os = "macos")]
fn macos_default_interface() -> Option<String> {
    let text = stdout_text(
        Command::new("/sbin/route").args(["-n", "get", "default"]),
        "读取 macOS 默认接口",
    )
    .ok()?;
    text.lines().find_map(|line| {
        line.trim()
            .strip_prefix("interface:")
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_string)
    })
}

#[cfg(target_os = "macos")]
fn parse_macos_ifconfig(
    text: &str,
    default_name: Option<&str>,
) -> Result<Vec<Ipv4Interface>, String> {
    let mut current_name: Option<&str> = None;
    let mut interfaces = Vec::new();
    for line in text.lines() {
        if !line.starts_with(char::is_whitespace) {
            current_name = line.split_once(':').map(|(name, _)| name);
            continue;
        }
        let Some(name) = current_name else {
            continue;
        };
        let fields = line.split_whitespace().collect::<Vec<_>>();
        if fields.first().copied() != Some("inet") {
            continue;
        }
        let Some(address) = fields.get(1).and_then(|value| value.parse().ok()) else {
            continue;
        };
        let Some(netmask) = fields
            .windows(2)
            .find(|fields| fields[0] == "netmask")
            .and_then(|fields| parse_hex_netmask(fields[1]))
        else {
            continue;
        };
        if let Ok(parsed) = interface(name, address, netmask.count_ones() as u8, default_name) {
            interfaces.push(parsed);
        }
    }
    Ok(interfaces)
}

#[cfg(target_os = "macos")]
fn parse_hex_netmask(value: &str) -> Option<u32> {
    u32::from_str_radix(value.strip_prefix("0x").unwrap_or(value), 16).ok()
}

#[cfg(target_os = "macos")]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    use objc2_core_wlan::CWWiFiClient;

    let client = unsafe { CWWiFiClient::sharedWiFiClient() };
    Ok(unsafe { client.interface() }.is_some())
}

#[cfg(target_os = "linux")]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    let default_name = linux_default_interface();
    let text = stdout_text(
        Command::new("ip").args(["-o", "-4", "addr", "show", "up"]),
        "枚举 Linux IPv4 接口",
    )?;
    parse_linux_ip_addr(&text, default_name.as_deref())
}

#[cfg(target_os = "linux")]
fn linux_default_interface() -> Option<String> {
    let text = stdout_text(
        Command::new("ip").args(["-4", "route", "show", "default"]),
        "读取 Linux 默认接口",
    )
    .ok()?;
    let fields = text.split_whitespace().collect::<Vec<_>>();
    fields
        .windows(2)
        .find(|fields| fields[0] == "dev")
        .map(|fields| fields[1].to_string())
}

#[cfg(target_os = "linux")]
fn parse_linux_ip_addr(
    text: &str,
    default_name: Option<&str>,
) -> Result<Vec<Ipv4Interface>, String> {
    let mut interfaces = Vec::new();
    for line in text.lines() {
        let fields = line.split_whitespace().collect::<Vec<_>>();
        let Some(inet_index) = fields.iter().position(|field| *field == "inet") else {
            continue;
        };
        let Some(name) = fields.get(1).map(|value| value.trim_end_matches(':')) else {
            continue;
        };
        let Some((address, prefix)) = fields
            .get(inet_index + 1)
            .and_then(|value| value.split_once('/'))
        else {
            continue;
        };
        let (Ok(address), Ok(prefix)) = (address.parse(), prefix.parse()) else {
            continue;
        };
        if let Ok(parsed) = interface(name, address, prefix, default_name) {
            interfaces.push(parsed);
        }
    }
    Ok(interfaces)
}

#[cfg(target_os = "linux")]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    let entries =
        std::fs::read_dir("/sys/class/net").map_err(|_| "无法枚举 Linux 网络接口".to_string())?;
    Ok(entries.filter_map(Result::ok).any(|entry| {
        entry.path().join("wireless").is_dir()
            || entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with("wl"))
    }))
}

#[cfg(target_os = "windows")]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    let default_name = windows_default_interface();
    let script = concat!(
        "Get-NetIPAddress -AddressFamily IPv4 | ",
        "Where-Object {$_.AddressState -eq 'Preferred'} | ",
        "ForEach-Object {\"$($_.InterfaceIndex)`t$($_.InterfaceAlias)`t",
        "$($_.IPAddress)`t$($_.PrefixLength)\"}"
    );
    let text = stdout_text(
        Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]),
        "枚举 Windows IPv4 接口",
    )?;
    parse_windows_ip_addresses(&text, default_name.as_deref())
}

#[cfg(target_os = "windows")]
fn windows_default_interface() -> Option<String> {
    let script = concat!(
        "Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | ",
        "Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty InterfaceIndex"
    );
    stdout_text(
        Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]),
        "读取 Windows 默认接口",
    )
    .ok()
    .map(|value| value.trim().to_string())
    .filter(|value| !value.is_empty())
}

#[cfg(target_os = "windows")]
fn parse_windows_ip_addresses(
    text: &str,
    default_index: Option<&str>,
) -> Result<Vec<Ipv4Interface>, String> {
    let mut interfaces = Vec::new();
    for line in text.lines() {
        let mut fields = line.splitn(4, '\t');
        let (Some(index), Some(name), Some(address), Some(prefix)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let (Ok(address), Ok(prefix)) = (address.parse(), prefix.parse()) else {
            continue;
        };
        if let Ok(mut parsed) = interface(name, address, prefix, None) {
            parsed.id = format!("{index}|{address}");
            parsed.is_default = default_index.is_some_and(|default| default == index);
            interfaces.push(parsed);
        }
    }
    Ok(interfaces)
}

#[cfg(target_os = "windows")]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    let script = concat!(
        "@(Get-NetAdapter -Physical | ",
        "Where-Object {$_.InterfaceDescription -match 'Wireless|Wi-Fi|802.11'}).Count"
    );
    let text = stdout_text(
        Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", script]),
        "探测 Windows WiFi 接口",
    )?;
    text.trim()
        .parse::<u32>()
        .map(|count| count > 0)
        .map_err(|_| "Windows WiFi 接口探测结果无效".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    Err("当前系统不支持网络接口枚举".to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broadcast_address_uses_the_interface_prefix() {
        assert_eq!(
            broadcast_address(Ipv4Addr::new(192, 168, 10, 42), 24),
            Ok(Ipv4Addr::new(192, 168, 10, 255))
        );
    }

    #[test]
    fn subnet_overlap_detects_softap_route_conflict() {
        assert_eq!(
            subnet_overlaps(
                Ipv4Addr::new(192, 168, 240, 20),
                24,
                Ipv4Addr::new(192, 168, 240, 1),
                24,
            ),
            Ok(true)
        );
    }

    #[test]
    fn interface_selection_rejects_an_unknown_id() {
        assert!(select_active_interface(&[], "missing").is_err());
    }

    #[test]
    fn smartconfig_rejects_link_local_and_host_only_interfaces() {
        let link_local = interface("en0", Ipv4Addr::new(169, 254, 1, 3), 16, None).unwrap();
        let host_only = interface("utun0", Ipv4Addr::new(10, 1, 2, 3), 32, None).unwrap();

        assert!(!supports_smartconfig_broadcast(&link_local));
        assert!(!supports_smartconfig_broadcast(&host_only));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_parser_marks_the_default_interface() {
        let parsed = parse_macos_ifconfig(
            "en0: flags=8863<UP,BROADCAST,RUNNING>\n\
             \tinet 192.168.3.12 netmask 0xffffff00 broadcast 192.168.3.255\n",
            Some("en0"),
        )
        .unwrap();

        assert!(parsed.first().is_some_and(|interface| interface.is_default));
    }
}
