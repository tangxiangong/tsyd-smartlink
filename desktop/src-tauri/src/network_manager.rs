//! Linux NetworkManager D-Bus integration.
//!
//! Provisioning credentials are sent as D-Bus values and are never placed in
//! process arguments, logs, or temporary files.

use std::{collections::HashMap, thread, time::Duration};

use zbus::{
    blocking::{Connection, Proxy},
    zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value},
};
use zeroize::Zeroizing;

const NM_DESTINATION: &str = "org.freedesktop.NetworkManager";
const NM_PATH: &str = "/org/freedesktop/NetworkManager";
const NM_INTERFACE: &str = "org.freedesktop.NetworkManager";
const NM_SETTINGS_PATH: &str = "/org/freedesktop/NetworkManager/Settings";
const NM_SETTINGS_INTERFACE: &str = "org.freedesktop.NetworkManager.Settings";
const NM_DEVICE_INTERFACE: &str = "org.freedesktop.NetworkManager.Device";
const NM_WIRELESS_INTERFACE: &str = "org.freedesktop.NetworkManager.Device.Wireless";
const NM_ACCESS_POINT_INTERFACE: &str = "org.freedesktop.NetworkManager.AccessPoint";
const NM_ACTIVE_CONNECTION_INTERFACE: &str = "org.freedesktop.NetworkManager.Connection.Active";
const NM_SETTINGS_CONNECTION_INTERFACE: &str = "org.freedesktop.NetworkManager.Settings.Connection";
const NM_DEVICE_TYPE_WIFI: u32 = 2;
const NM_DEVICE_STATE_ACTIVATED: u32 = 100;
const NM_SETTINGS_ADD_CONNECTION2_FLAG_IN_MEMORY: u32 = 0x2;

type Settings = HashMap<String, HashMap<String, OwnedValue>>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActiveWifi {
    pub ssid: String,
    pub profile_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AccessPoint {
    pub ssid: String,
    pub rssi: i32,
}

fn connection() -> Result<Connection, String> {
    Connection::system().map_err(|_| {
        "NetworkManager D-Bus 不可用；请确认 NetworkManager 服务已安装并正在运行".to_string()
    })
}

fn nm_proxy(connection: &Connection) -> Result<Proxy<'_>, String> {
    Proxy::new(connection, NM_DESTINATION, NM_PATH, NM_INTERFACE)
        .map_err(|_| "NetworkManager D-Bus 接口不可用".to_string())
}

fn settings_proxy(connection: &Connection) -> Result<Proxy<'_>, String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        NM_SETTINGS_PATH,
        NM_SETTINGS_INTERFACE,
    )
    .map_err(|_| "NetworkManager 设置服务不可用".to_string())
}

fn wifi_devices(connection: &Connection) -> Result<Vec<OwnedObjectPath>, String> {
    let devices: Vec<OwnedObjectPath> = nm_proxy(connection)?
        .call("GetDevices", &())
        .map_err(|_| "NetworkManager 无法枚举网络接口".to_string())?;
    Ok(devices
        .into_iter()
        .filter_map(|path| {
            let device = Proxy::new(
                connection,
                NM_DESTINATION,
                path.as_str(),
                NM_DEVICE_INTERFACE,
            )
            .ok()?;
            let is_wifi = device.get_property::<u32>("DeviceType").ok()? == NM_DEVICE_TYPE_WIFI;
            drop(device);
            is_wifi.then_some(path)
        })
        .collect())
}

fn connected_wifi_device(connection: &Connection) -> Result<Option<OwnedObjectPath>, String> {
    for path in wifi_devices(connection)? {
        let device = Proxy::new(
            connection,
            NM_DESTINATION,
            path.as_str(),
            NM_DEVICE_INTERFACE,
        )
        .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?;
        let is_connected =
            device.get_property::<u32>("State").unwrap_or_default() == NM_DEVICE_STATE_ACTIVATED;
        drop(device);
        if is_connected {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

fn active_connection_for_device(
    connection: &Connection,
    device_path: &OwnedObjectPath,
) -> Result<OwnedObjectPath, String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        device_path.as_str(),
        NM_DEVICE_INTERFACE,
    )
    .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?
    .get_property("ActiveConnection")
    .map_err(|_| "NetworkManager 无法读取当前 WiFi 连接".to_string())
}

fn active_ssid(connection: &Connection, device_path: &OwnedObjectPath) -> Result<String, String> {
    let wireless = Proxy::new(
        connection,
        NM_DESTINATION,
        device_path.as_str(),
        NM_WIRELESS_INTERFACE,
    )
    .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?;
    let access_point: OwnedObjectPath = wireless
        .get_property("ActiveAccessPoint")
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 热点".to_string())?;
    let access_point = Proxy::new(
        connection,
        NM_DESTINATION,
        access_point.as_str(),
        NM_ACCESS_POINT_INTERFACE,
    )
    .map_err(|_| "NetworkManager 当前 WiFi 热点不可用".to_string())?;
    let ssid: Vec<u8> = access_point
        .get_property("Ssid")
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 名称".to_string())?;
    String::from_utf8(ssid).map_err(|_| "当前 WiFi 名称不是有效 UTF-8".to_string())
}

fn active_bssid(connection: &Connection, device_path: &OwnedObjectPath) -> Result<String, String> {
    let wireless = Proxy::new(
        connection,
        NM_DESTINATION,
        device_path.as_str(),
        NM_WIRELESS_INTERFACE,
    )
    .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?;
    let access_point: OwnedObjectPath = wireless
        .get_property("ActiveAccessPoint")
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 热点".to_string())?;
    Proxy::new(
        connection,
        NM_DESTINATION,
        access_point.as_str(),
        NM_ACCESS_POINT_INTERFACE,
    )
    .map_err(|_| "NetworkManager 当前 WiFi 热点不可用".to_string())?
    .get_property("HwAddress")
    .map_err(|_| "NetworkManager 无法读取当前 WiFi 的 BSSID".to_string())
}

pub(crate) fn is_available() -> Result<(), String> {
    let connection = connection()?;
    nm_proxy(&connection)?
        .get_property::<u32>("State")
        .map(|_| ())
        .map_err(|_| {
            "NetworkManager D-Bus 不可用；请确认 NetworkManager 服务已安装并正在运行".to_string()
        })
}

pub(crate) fn current_wifi() -> Result<Option<ActiveWifi>, String> {
    let connection = connection()?;
    let Some(device_path) = connected_wifi_device(&connection)? else {
        return Ok(None);
    };
    let active_path = active_connection_for_device(&connection, &device_path)?;
    let active = Proxy::new(
        &connection,
        NM_DESTINATION,
        active_path.as_str(),
        NM_ACTIVE_CONNECTION_INTERFACE,
    )
    .map_err(|_| "NetworkManager 当前连接不可用".to_string())?;
    let profile_path: OwnedObjectPath = active
        .get_property("Connection")
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 恢复配置".to_string())?;
    Ok(Some(ActiveWifi {
        ssid: active_ssid(&connection, &device_path)?,
        profile_path: profile_path.to_string(),
    }))
}

pub(crate) fn current_password(expected_ssid: &str) -> Result<Zeroizing<String>, String> {
    let connection = connection()?;
    let current = current_wifi()?.ok_or_else(|| "NetworkManager 未找到当前 WiFi".to_string())?;
    if current.ssid != expected_ssid {
        return Err("NetworkManager 当前 WiFi 已发生变化，请手工输入密码".to_string());
    }
    let profile = Proxy::new(
        &connection,
        NM_DESTINATION,
        current.profile_path.as_str(),
        NM_SETTINGS_CONNECTION_INTERFACE,
    )
    .map_err(|_| "NetworkManager 当前 WiFi 配置不可用".to_string())?;
    let secrets: Settings = profile
        .call("GetSecrets", &("802-11-wireless-security"))
        .map_err(|_| "NetworkManager 未允许读取当前 WiFi 密码，请手工输入".to_string())?;
    let value = secrets
        .get("802-11-wireless-security")
        .and_then(|security| security.get("psk"))
        .ok_or_else(|| "当前 WiFi 配置没有可共享的密码，请手工输入".to_string())?;
    let password =
        <&str>::try_from(value).map_err(|_| "NetworkManager 返回了无效的 WiFi 密码".to_string())?;
    Ok(Zeroizing::new(password.to_owned()))
}

pub(crate) fn current_bssid(expected_ssid: &str) -> Result<String, String> {
    let connection = connection()?;
    let device_path = connected_wifi_device(&connection)?
        .ok_or_else(|| "NetworkManager 未找到当前 WiFi".to_string())?;
    if active_ssid(&connection, &device_path)? != expected_ssid {
        return Err("目标 WiFi 不是电脑当前连接的网络，请在高级设置中输入 BSSID".to_string());
    }
    active_bssid(&connection, &device_path)
}

pub(crate) fn scan() -> Result<Vec<AccessPoint>, String> {
    let connection = connection()?;
    let mut result = Vec::new();
    for device_path in wifi_devices(&connection)? {
        let wireless = Proxy::new(
            &connection,
            NM_DESTINATION,
            device_path.as_str(),
            NM_WIRELESS_INTERFACE,
        )
        .map_err(|_| "NetworkManager WiFi 扫描接口不可用".to_string())?;
        let options: HashMap<&str, Value<'_>> = HashMap::new();
        let _ = wireless.call::<_, _, ()>("RequestScan", &options);
        thread::sleep(Duration::from_millis(1200));
        let paths: Vec<OwnedObjectPath> = wireless
            .get_property("AccessPoints")
            .map_err(|_| "NetworkManager 无法读取 WiFi 扫描结果".to_string())?;
        for path in paths {
            let access_point = Proxy::new(
                &connection,
                NM_DESTINATION,
                path.as_str(),
                NM_ACCESS_POINT_INTERFACE,
            )
            .map_err(|_| "NetworkManager WiFi 扫描结果不可用".to_string())?;
            let ssid: Vec<u8> = match access_point.get_property("Ssid") {
                Ok(ssid) => ssid,
                Err(_) => continue,
            };
            let Ok(ssid) = String::from_utf8(ssid) else {
                continue;
            };
            if ssid.is_empty() {
                continue;
            }
            let strength = access_point
                .get_property::<u8>("Strength")
                .unwrap_or_default();
            result.push(AccessPoint {
                ssid,
                rssi: i32::from(strength) / 2 - 100,
            });
        }
    }
    Ok(result)
}

pub(crate) fn join_softap(
    ssid: &str,
    password: &str,
    profile_name: &str,
) -> Result<String, String> {
    let connection = connection()?;
    let device_path = wifi_devices(&connection)?
        .into_iter()
        .next()
        .ok_or_else(|| "NetworkManager 未找到 WiFi 接口".to_string())?;
    let uuid = uuid::Uuid::new_v4().to_string();
    let mut settings: HashMap<&str, HashMap<&str, Value<'_>>> = HashMap::new();
    settings.insert(
        "connection",
        HashMap::from([
            ("id", Value::from(profile_name)),
            ("uuid", Value::from(uuid.as_str())),
            ("type", Value::from("802-11-wireless")),
            ("autoconnect", Value::from(false)),
        ]),
    );
    settings.insert(
        "802-11-wireless",
        HashMap::from([
            ("ssid", Value::from(ssid.as_bytes())),
            ("mode", Value::from("infrastructure")),
            ("hidden", Value::from(true)),
            ("security", Value::from("802-11-wireless-security")),
        ]),
    );
    settings.insert(
        "802-11-wireless-security",
        HashMap::from([
            ("key-mgmt", Value::from("wpa-psk")),
            ("psk", Value::from(password)),
        ]),
    );
    settings.insert("ipv4", HashMap::from([("method", Value::from("auto"))]));
    settings.insert("ipv6", HashMap::from([("method", Value::from("auto"))]));
    let options: HashMap<&str, Value<'_>> = HashMap::new();
    let (profile_path, _): (OwnedObjectPath, HashMap<String, OwnedValue>) =
        settings_proxy(&connection)?
            .call(
                "AddConnection2",
                &(
                    settings,
                    NM_SETTINGS_ADD_CONNECTION2_FLAG_IN_MEMORY,
                    options,
                ),
            )
            .map_err(|_| "NetworkManager 无法创建临时设备热点配置".to_string())?;
    let root =
        ObjectPath::try_from("/").map_err(|_| "NetworkManager D-Bus 路径无效".to_string())?;
    let _: OwnedObjectPath = nm_proxy(&connection)?
        .call("ActivateConnection", &(&profile_path, &device_path, root))
        .map_err(|_| {
            let _ = delete_profile_with_connection(&connection, profile_path.as_str());
            "NetworkManager 无法加入设备热点".to_string()
        })?;
    Ok(profile_path.to_string())
}

pub(crate) fn activate_profile(profile_path: &str) -> Result<(), String> {
    let connection = connection()?;
    let profile_path = OwnedObjectPath::try_from(profile_path)
        .map_err(|_| "NetworkManager WiFi 恢复配置无效".to_string())?;
    let device_path = wifi_devices(&connection)?
        .into_iter()
        .next()
        .ok_or_else(|| "NetworkManager 未找到 WiFi 接口".to_string())?;
    let root =
        ObjectPath::try_from("/").map_err(|_| "NetworkManager D-Bus 路径无效".to_string())?;
    nm_proxy(&connection)?
        .call::<_, _, OwnedObjectPath>("ActivateConnection", &(&profile_path, &device_path, root))
        .map(|_| ())
        .map_err(|_| "NetworkManager 无法恢复原 WiFi 网络".to_string())
}

pub(crate) fn deactivate_profile(profile_path: &str) -> Result<(), String> {
    let connection = connection()?;
    let active_paths: Vec<OwnedObjectPath> = nm_proxy(&connection)?
        .get_property("ActiveConnections")
        .map_err(|_| "NetworkManager 无法读取活动连接".to_string())?;
    for active_path in active_paths {
        let active = Proxy::new(
            &connection,
            NM_DESTINATION,
            active_path.as_str(),
            NM_ACTIVE_CONNECTION_INTERFACE,
        )
        .map_err(|_| "NetworkManager 活动连接不可用".to_string())?;
        let connection_path: OwnedObjectPath = match active.get_property("Connection") {
            Ok(path) => path,
            Err(_) => continue,
        };
        if connection_path.as_str() == profile_path {
            return nm_proxy(&connection)?
                .call::<_, _, ()>("DeactivateConnection", &active_path)
                .map_err(|_| "NetworkManager 无法断开设备热点".to_string());
        }
    }
    Ok(())
}

fn delete_profile_with_connection(
    connection: &Connection,
    profile_path: &str,
) -> Result<(), String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        profile_path,
        NM_SETTINGS_CONNECTION_INTERFACE,
    )
    .map_err(|_| "NetworkManager 临时配置不可用".to_string())?
    .call::<_, _, ()>("Delete", &())
    .map_err(|_| "NetworkManager 无法删除临时设备热点配置".to_string())
}

pub(crate) fn delete_profile(profile_path: &str) -> Result<(), String> {
    let connection = connection()?;
    delete_profile_with_connection(&connection, profile_path)
}

pub(crate) fn cleanup_profiles(profile_prefix: &str) -> Result<(), String> {
    let connection = connection()?;
    let paths: Vec<OwnedObjectPath> = settings_proxy(&connection)?
        .call("ListConnections", &())
        .map_err(|_| "NetworkManager 无法读取 WiFi 配置".to_string())?;
    for path in paths {
        let profile = Proxy::new(
            &connection,
            NM_DESTINATION,
            path.as_str(),
            NM_SETTINGS_CONNECTION_INTERFACE,
        )
        .map_err(|_| "NetworkManager WiFi 配置不可用".to_string())?;
        let settings: Settings = match profile.call("GetSettings", &()) {
            Ok(settings) => settings,
            Err(_) => continue,
        };
        let id = settings
            .get("connection")
            .and_then(|group| group.get("id"))
            .and_then(|value| <&str>::try_from(value).ok());
        if id.is_some_and(|id| id.starts_with(profile_prefix)) {
            profile
                .call::<_, _, ()>("Delete", &())
                .map_err(|_| "NetworkManager 无法清理过期设备热点配置".to_string())?;
        }
    }
    Ok(())
}
