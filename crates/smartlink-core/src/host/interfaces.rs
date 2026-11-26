//! 枚举 IPv4 接口并计算网络地址，供 SoftAP 配网选择可广播的接口。

use std::net::Ipv4Addr;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use std::process::{Command, Output};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ipv4Interface {
    pub id: String,
    pub name: String,
    pub address: Ipv4Addr,
    pub prefix_length: u8,
    pub broadcast_address: Ipv4Addr,
    pub is_default: bool,
}

pub fn enumerate_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    platform_ipv4_interfaces()
}

pub fn wifi_adapter_available() -> Result<bool, String> {
    platform_wifi_adapter_available()
}

/// 判断接口能否用于定向广播；SoftAP 终态发现的 UDP 通道依赖它。
pub fn supports_directed_broadcast(interface: &Ipv4Interface) -> bool {
    interface.prefix_length <= 30
        && !interface.address.is_loopback()
        && !interface.address.is_link_local()
        && !interface.name.starts_with("utun")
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

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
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

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn stdout_text(command: &mut Command, action: &str) -> Result<String, String> {
    let output = command_output(command, action)?;
    String::from_utf8(output.stdout).map_err(|_| format!("{action}返回了无效文本"))
}

#[cfg(target_os = "windows")]
fn powershell_command(script: &str) -> Command {
    use std::os::windows::process::CommandExt;

    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let mut command = Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW);
    command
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
    let text = stdout_text(&mut powershell_command(script), "枚举 Windows IPv4 接口")?;
    parse_windows_ip_addresses(&text, default_name.as_deref())
}

#[cfg(target_os = "windows")]
fn windows_default_interface() -> Option<String> {
    let script = concat!(
        "Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | ",
        "Sort-Object RouteMetric | Select-Object -First 1 -ExpandProperty InterfaceIndex"
    );
    stdout_text(&mut powershell_command(script), "读取 Windows 默认接口")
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
    let text = stdout_text(&mut powershell_command(script), "探测 Windows WiFi 接口")?;
    text.trim()
        .parse::<u32>()
        .map(|count| count > 0)
        .map_err(|_| "Windows WiFi 接口探测结果无效".to_string())
}

/// 解析 Windows 防火墙的 `AllowUnicastResponseToMulticast` 探测结果。
///
/// 该策略默认对全部配置文件开启：出站广播会建立一个 4 秒的 ALE 流，允许来自任意远端的
/// 单播回包。被策略关闭后，SoftAP 终态发现所依赖的“广播发出、设备单播回复”会被静默丢弃。
#[cfg(any(target_os = "windows", test))]
fn parse_unicast_reply_policy(output: &str) -> Option<bool> {
    match output.trim() {
        "blocked" => Some(true),
        "allowed" => Some(false),
        _ => None,
    }
}

/// 探测当前生效的防火墙配置文件是否禁止单播回包。
///
/// 只有**活动**配置文件对 Wi-Fi 适配器生效：同一台机器上专用网络放行、公用网络被
/// 策略禁止是完全可能的。因此先取当前连接的网络类别映射到配置文件，再只查询这些
/// 配置文件。同时必须使用 `ActiveStore`：组策略写入活动存储，不带该参数的查询读的是
/// 持久存储，会漏掉策略下发的禁用。
///
/// `None` 表示无法确定（PowerShell 不可用、没有活动连接或输出异常），此时不能据此
/// 断言用户环境有问题。结果在进程内缓存：防火墙策略不会在配网过程中变化，而每次探测
/// 都要冷启动 PowerShell。
#[cfg(target_os = "windows")]
pub fn broadcast_reply_blocked() -> Option<bool> {
    use std::sync::LazyLock;

    static BLOCKED: LazyLock<Option<bool>> = LazyLock::new(|| {
        let script = concat!(
            "$names = Get-NetConnectionProfile | ForEach-Object { ",
            "switch ($_.NetworkCategory) {",
            "'DomainAuthenticated' {'Domain'} 'Private' {'Private'} 'Public' {'Public'} ",
            "} } | Select-Object -Unique;",
            "if ($names.Count -eq 0) {'unknown'} ",
            "elseif ((Get-NetFirewallProfile -PolicyStore ActiveStore -Name $names | ",
            "Where-Object {$_.Enabled -eq $true -and ",
            "$_.AllowUnicastResponseToMulticast -eq $false}).Count -gt 0) {'blocked'} ",
            "else {'allowed'}"
        );
        stdout_text(
            &mut powershell_command(script),
            "读取 Windows 防火墙单播回包策略",
        )
        .ok()
        .as_deref()
        .and_then(parse_unicast_reply_policy)
    });
    *BLOCKED
}

#[cfg(not(target_os = "windows"))]
pub fn broadcast_reply_blocked() -> Option<bool> {
    None
}

#[cfg(target_os = "android")]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    let json = super::android::call("interfaces", "", "")?.ok_or("Android 未返回网络接口")?;
    let links: Vec<(String, Ipv4Addr, u8, bool)> = serde_json::from_str(&json)
        .map_err(|error| format!("Android 网络接口数据无效：{error}"))?;
    Ok(links
        .into_iter()
        .filter_map(|(name, address, prefix, preferred)| {
            interface(&name, address, prefix, preferred.then_some(name.as_str())).ok()
        })
        .collect())
}

#[cfg(target_os = "android")]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    Ok(super::android::call("wifiEnabled", "", "")?.as_deref() == Some("true"))
}

#[cfg(target_os = "ios")]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    Ok(mobile::ipv4_addresses()?
        .into_iter()
        .filter(|(name, _, _)| name == "en0")
        .filter_map(|(name, address, prefix)| interface(&name, address, prefix, Some(&name)).ok())
        .collect())
}

#[cfg(target_os = "ios")]
fn platform_wifi_adapter_available() -> Result<bool, String> {
    Ok(!platform_ipv4_interfaces()?.is_empty())
}

#[cfg(target_os = "ios")]
mod mobile {
    use std::{ffi::CStr, net::Ipv4Addr, ptr};

    /// 手机沙盒中无法调用 ifconfig / ip，直接读取 `getifaddrs`。
    pub(super) fn ipv4_addresses() -> Result<Vec<(String, Ipv4Addr, u8)>, String> {
        let mut list = ptr::null_mut::<libc::ifaddrs>();
        // SAFETY: 成功时 getifaddrs 写入链表头，链表在 freeifaddrs 前一直有效。
        if unsafe { libc::getifaddrs(&mut list) } != 0 {
            return Err("枚举网络接口失败".to_string());
        }
        let mut addresses = Vec::new();
        let mut cursor = list;
        while !cursor.is_null() {
            // SAFETY: cursor 指向 getifaddrs 返回链表中的一个节点。
            let entry = unsafe { &*cursor };
            cursor = entry.ifa_next;
            if entry.ifa_flags & libc::IFF_UP as libc::c_uint == 0
                || entry.ifa_addr.is_null()
                || entry.ifa_netmask.is_null()
                || entry.ifa_name.is_null()
                // SAFETY: ifa_addr 非空，指向一个 sockaddr。
                || i32::from(unsafe { (*entry.ifa_addr).sa_family }) != libc::AF_INET
            {
                continue;
            }
            // SAFETY: 地址族为 AF_INET，地址与掩码都是 sockaddr_in；名称是以 NUL 结尾的 C 字符串。
            let (address, netmask, name) = unsafe {
                (
                    &*entry.ifa_addr.cast::<libc::sockaddr_in>(),
                    &*entry.ifa_netmask.cast::<libc::sockaddr_in>(),
                    CStr::from_ptr(entry.ifa_name),
                )
            };
            addresses.push((
                name.to_string_lossy().into_owned(),
                Ipv4Addr::from(u32::from_be(address.sin_addr.s_addr)),
                u32::from_be(netmask.sin_addr.s_addr).count_ones() as u8,
            ));
        }
        // SAFETY: list 来自成功的 getifaddrs，且之后不再访问。
        unsafe { libc::freeifaddrs(list) };
        Ok(addresses)
    }
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios",
    target_os = "android"
)))]
fn platform_ipv4_interfaces() -> Result<Vec<Ipv4Interface>, String> {
    Err("当前系统不支持网络接口枚举".to_string())
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "windows",
    target_os = "linux",
    target_os = "ios",
    target_os = "android"
)))]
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
    fn firewall_policy_probe_only_trusts_explicit_answers() {
        // 只有明确的 blocked 才能断言“策略禁用了单播回包”。
        assert_eq!(parse_unicast_reply_policy("blocked\n"), Some(true));
        assert_eq!(parse_unicast_reply_policy("allowed\n"), Some(false));
        // PowerShell 未安装、报错或输出多余的横幅时，结论未知，不能据此误报用户环境。
        assert_eq!(parse_unicast_reply_policy(""), None);
        assert_eq!(
            parse_unicast_reply_policy("Get-NetFirewallProfile : 无法识别"),
            None
        );
    }

    #[test]
    fn directed_broadcast_rejects_link_local_and_host_only_interfaces() {
        let link_local = interface("en0", Ipv4Addr::new(169, 254, 1, 3), 16, None).unwrap();
        let host_only = interface("utun0", Ipv4Addr::new(10, 1, 2, 3), 32, None).unwrap();

        assert!(!supports_directed_broadcast(&link_local));
        assert!(!supports_directed_broadcast(&host_only));
    }

    #[test]
    fn directed_broadcast_rejects_utun_even_with_a_broadcast_prefix() {
        let tunnel = interface("utun9", Ipv4Addr::new(198, 18, 0, 1), 24, Some("utun9")).unwrap();

        assert!(!supports_directed_broadcast(&tunnel));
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
