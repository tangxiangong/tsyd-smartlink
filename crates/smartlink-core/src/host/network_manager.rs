//! 通过 D-Bus 管理 Linux NetworkManager 配网，凭据仅在内存中传递。

use std::{collections::HashMap, thread, time::Duration};

// 调用方在阻塞线程等待，zbus 在后台驱动 D-Bus 连接，扫描间隔内仍能接收消息。
use futures::executor::block_on;
use zbus::{Connection, ObjectPath, OwnedObjectPath, OwnedVariant, Proxy, Variant};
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

type Settings = HashMap<String, HashMap<String, OwnedVariant>>;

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

async fn connection() -> Result<Connection, String> {
    Connection::system().await.map_err(|_| {
        "NetworkManager D-Bus 不可用；请确认 NetworkManager 服务已安装并正在运行".to_string()
    })
}

async fn nm_proxy(connection: &Connection) -> Result<Proxy<'_>, String> {
    Proxy::new(connection, NM_DESTINATION, NM_PATH, NM_INTERFACE)
        .await
        .map_err(|_| "NetworkManager D-Bus 接口不可用".to_string())
}

async fn settings_proxy(connection: &Connection) -> Result<Proxy<'_>, String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        NM_SETTINGS_PATH,
        NM_SETTINGS_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager 设置服务不可用".to_string())
}

async fn wifi_devices(connection: &Connection) -> Result<Vec<OwnedObjectPath>, String> {
    let devices: Vec<OwnedObjectPath> =
        nm_proxy(connection)
            .await?
            .call("GetDevices", &())
            .await
            .map_err(|_| "NetworkManager 无法枚举网络接口".to_string())?;
    let mut wifi = Vec::new();
    for path in devices {
        let Ok(device) = Proxy::new(
            connection,
            NM_DESTINATION,
            path.as_str(),
            NM_DEVICE_INTERFACE,
        )
        .await
        else {
            continue;
        };
        let is_wifi = matches!(
            device.get_property::<u32>("DeviceType").await,
            Ok(NM_DEVICE_TYPE_WIFI)
        );
        drop(device);
        if is_wifi {
            wifi.push(path);
        }
    }
    Ok(wifi)
}

async fn connected_wifi_device(connection: &Connection) -> Result<Option<OwnedObjectPath>, String> {
    for path in wifi_devices(connection).await? {
        let device = Proxy::new(
            connection,
            NM_DESTINATION,
            path.as_str(),
            NM_DEVICE_INTERFACE,
        )
        .await
        .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?;
        let is_connected = device
            .get_property::<u32>("State")
            .await
            .unwrap_or_default()
            == NM_DEVICE_STATE_ACTIVATED;
        drop(device);
        if is_connected {
            return Ok(Some(path));
        }
    }
    Ok(None)
}

async fn active_connection_for_device(
    connection: &Connection,
    device_path: &OwnedObjectPath,
) -> Result<OwnedObjectPath, String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        device_path.as_str(),
        NM_DEVICE_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?
    .get_property("ActiveConnection")
    .await
    .map_err(|_| "NetworkManager 无法读取当前 WiFi 连接".to_string())
}

async fn active_access_point<'a>(
    connection: &'a Connection,
    device_path: &OwnedObjectPath,
) -> Result<Proxy<'a>, String> {
    let wireless = Proxy::new(
        connection,
        NM_DESTINATION,
        device_path.as_str(),
        NM_WIRELESS_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager WiFi 接口不可用".to_string())?;
    let access_point: OwnedObjectPath = wireless
        .get_property("ActiveAccessPoint")
        .await
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 热点".to_string())?;
    Proxy::new(
        connection,
        NM_DESTINATION,
        access_point,
        NM_ACCESS_POINT_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager 当前 WiFi 热点不可用".to_string())
}

async fn access_point_ssid(access_point: &Proxy<'_>) -> Result<String, String> {
    let ssid: Vec<u8> = access_point
        .get_property("Ssid")
        .await
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 名称".to_string())?;
    String::from_utf8(ssid).map_err(|_| "当前 WiFi 名称不是有效 UTF-8".to_string())
}

pub(crate) fn is_available() -> Result<(), String> {
    block_on(async {
        let connection = connection().await?;
        nm_proxy(&connection)
            .await?
            .get_property::<u32>("State")
            .await
            .map(|_| ())
            .map_err(|_| {
                "NetworkManager D-Bus 不可用；请确认 NetworkManager 服务已安装并正在运行"
                    .to_string()
            })
    })
}

pub(crate) fn current_wifi() -> Result<Option<ActiveWifi>, String> {
    block_on(async {
        let connection = connection().await?;
        current_wifi_with_connection(&connection).await
    })
}

async fn current_wifi_with_connection(
    connection: &Connection,
) -> Result<Option<ActiveWifi>, String> {
    let Some(device_path) = connected_wifi_device(connection).await? else {
        return Ok(None);
    };
    let active_path = active_connection_for_device(connection, &device_path).await?;
    let active = Proxy::new(
        connection,
        NM_DESTINATION,
        active_path.as_str(),
        NM_ACTIVE_CONNECTION_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager 当前连接不可用".to_string())?;
    let profile_path: OwnedObjectPath = active
        .get_property("Connection")
        .await
        .map_err(|_| "NetworkManager 无法读取当前 WiFi 恢复配置".to_string())?;
    let access_point = active_access_point(connection, &device_path).await?;
    Ok(Some(ActiveWifi {
        ssid: access_point_ssid(&access_point).await?,
        profile_path: profile_path.to_string(),
    }))
}

pub(crate) fn current_wifi_is_24ghz(expected_ssid: &str) -> Result<bool, String> {
    block_on(async {
        let connection = connection().await?;
        let device = connected_wifi_device(&connection)
            .await?
            .ok_or_else(|| "NetworkManager 未找到当前 WiFi".to_string())?;
        let access_point = active_access_point(&connection, &device).await?;
        if access_point_ssid(&access_point).await? != expected_ssid {
            return Err("NetworkManager 当前 WiFi 已发生变化".to_string());
        }
        let frequency_mhz: u32 = access_point
            .get_property("Frequency")
            .await
            .map_err(|_| "NetworkManager 无法读取当前 WiFi 频率".to_string())?;
        if frequency_mhz == 0 {
            return Err("NetworkManager 未提供当前 WiFi 频率".to_string());
        }
        Ok((2400..=2500).contains(&frequency_mhz))
    })
}

pub(crate) fn current_password(expected_ssid: &str) -> Result<Zeroizing<String>, String> {
    block_on(async {
        let connection = connection().await?;
        let current = current_wifi_with_connection(&connection)
            .await?
            .ok_or_else(|| "NetworkManager 未找到当前 WiFi".to_string())?;
        if current.ssid != expected_ssid {
            return Err("NetworkManager 当前 WiFi 已发生变化，请手工输入密码".to_string());
        }
        let profile = Proxy::new(
            &connection,
            NM_DESTINATION,
            current.profile_path.as_str(),
            NM_SETTINGS_CONNECTION_INTERFACE,
        )
        .await
        .map_err(|_| "NetworkManager 当前 WiFi 配置不可用".to_string())?;
        let secrets: Settings = profile
            .call("GetSecrets", &"802-11-wireless-security")
            .await
            .map_err(|_| "NetworkManager 未允许读取当前 WiFi 密码，请手工输入".to_string())?;
        let value = secrets
            .get("802-11-wireless-security")
            .and_then(|security| security.get("psk"))
            .ok_or_else(|| "当前 WiFi 配置没有可共享的密码，请手工输入".to_string())?;
        let password = <&str>::try_from(value)
            .map_err(|_| "NetworkManager 返回了无效的 WiFi 密码".to_string())?;
        Ok(Zeroizing::new(password.to_owned()))
    })
}

pub(crate) fn scan() -> Result<Vec<AccessPoint>, String> {
    block_on(async {
        let connection = connection().await?;
        let mut result = Vec::new();
        for device_path in wifi_devices(&connection).await? {
            let wireless = Proxy::new(
                &connection,
                NM_DESTINATION,
                device_path.as_str(),
                NM_WIRELESS_INTERFACE,
            )
            .await
            .map_err(|_| "NetworkManager WiFi 扫描接口不可用".to_string())?;
            let options: HashMap<&str, Variant<'_>> = HashMap::new();
            let _ = wireless.call::<_, _, ()>("RequestScan", &options).await;
            thread::sleep(Duration::from_millis(1200));
            let paths: Vec<OwnedObjectPath> = wireless
                .get_property("AccessPoints")
                .await
                .map_err(|_| "NetworkManager 无法读取 WiFi 扫描结果".to_string())?;
            for path in paths {
                let access_point = Proxy::new(
                    &connection,
                    NM_DESTINATION,
                    path.as_str(),
                    NM_ACCESS_POINT_INTERFACE,
                )
                .await
                .map_err(|_| "NetworkManager WiFi 扫描结果不可用".to_string())?;
                let ssid: Vec<u8> = match access_point.get_property("Ssid").await {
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
                    .await
                    .unwrap_or_default();
                result.push(AccessPoint {
                    ssid,
                    rssi: i32::from(strength) / 2 - 100,
                });
            }
        }
        Ok(result)
    })
}

pub(crate) fn join_softap(
    ssid: &str,
    password: &str,
    profile_name: &str,
) -> Result<String, String> {
    block_on(async {
        let connection = connection().await?;
        let device_path = wifi_devices(&connection)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| "NetworkManager 未找到 WiFi 接口".to_string())?;
        let uuid = uuid::Uuid::new_v4().to_string();
        let mut settings: HashMap<&str, HashMap<&str, Variant<'_>>> = HashMap::new();
        settings.insert(
            "connection",
            HashMap::from([
                ("id", Variant::from(profile_name)),
                ("uuid", Variant::from(uuid.as_str())),
                ("type", Variant::from("802-11-wireless")),
                ("autoconnect", Variant::from(false)),
            ]),
        );
        settings.insert(
            "802-11-wireless",
            HashMap::from([
                ("ssid", Variant::from(ssid.as_bytes())),
                ("mode", Variant::from("infrastructure")),
                ("hidden", Variant::from(true)),
                ("security", Variant::from("802-11-wireless-security")),
            ]),
        );
        settings.insert(
            "802-11-wireless-security",
            HashMap::from([
                ("key-mgmt", Variant::from("wpa-psk")),
                ("psk", Variant::from(password)),
            ]),
        );
        settings.insert("ipv4", HashMap::from([("method", Variant::from("auto"))]));
        settings.insert("ipv6", HashMap::from([("method", Variant::from("auto"))]));
        let options: HashMap<&str, Variant<'_>> = HashMap::new();
        let nm = nm_proxy(&connection).await?;
        let root =
            ObjectPath::try_from("/").map_err(|_| "NetworkManager D-Bus 路径无效".to_string())?;
        let (profile_path, _): (OwnedObjectPath, HashMap<String, OwnedVariant>) =
            settings_proxy(&connection)
                .await?
                .call(
                    "AddConnection2",
                    &(
                        settings,
                        NM_SETTINGS_ADD_CONNECTION2_FLAG_IN_MEMORY,
                        options,
                    ),
                )
                .await
                .map_err(|_| "NetworkManager 无法创建临时设备热点配置".to_string())?;
        if nm
            .call::<_, _, OwnedObjectPath>(
                "ActivateConnection",
                &(&profile_path, &device_path, root),
            )
            .await
            .is_err()
        {
            let _ = delete_profile_with_connection(&connection, profile_path.as_str()).await;
            return Err("NetworkManager 无法加入设备热点".to_string());
        }
        Ok(profile_path.to_string())
    })
}

pub(crate) fn activate_profile(profile_path: &str) -> Result<(), String> {
    block_on(async {
        let connection = connection().await?;
        let profile_path = OwnedObjectPath::try_from(profile_path)
            .map_err(|_| "NetworkManager WiFi 恢复配置无效".to_string())?;
        let device_path = wifi_devices(&connection)
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| "NetworkManager 未找到 WiFi 接口".to_string())?;
        let root =
            ObjectPath::try_from("/").map_err(|_| "NetworkManager D-Bus 路径无效".to_string())?;
        nm_proxy(&connection)
            .await?
            .call::<_, _, OwnedObjectPath>(
                "ActivateConnection",
                &(&profile_path, &device_path, root),
            )
            .await
            .map(|_| ())
            .map_err(|_| "NetworkManager 无法恢复原 WiFi 网络".to_string())
    })
}

pub(crate) fn deactivate_profile(profile_path: &str) -> Result<(), String> {
    block_on(async {
        let connection = connection().await?;
        let active_paths: Vec<OwnedObjectPath> = nm_proxy(&connection)
            .await?
            .get_property("ActiveConnections")
            .await
            .map_err(|_| "NetworkManager 无法读取活动连接".to_string())?;
        for active_path in active_paths {
            let active = Proxy::new(
                &connection,
                NM_DESTINATION,
                active_path.as_str(),
                NM_ACTIVE_CONNECTION_INTERFACE,
            )
            .await
            .map_err(|_| "NetworkManager 活动连接不可用".to_string())?;
            let connection_path: OwnedObjectPath = match active.get_property("Connection").await {
                Ok(path) => path,
                Err(_) => continue,
            };
            if connection_path.as_str() == profile_path {
                return nm_proxy(&connection)
                    .await?
                    .call::<_, _, ()>("DeactivateConnection", &active_path)
                    .await
                    .map_err(|_| "NetworkManager 无法断开设备热点".to_string());
            }
        }
        Ok(())
    })
}

async fn delete_profile_with_connection(
    connection: &Connection,
    profile_path: &str,
) -> Result<(), String> {
    Proxy::new(
        connection,
        NM_DESTINATION,
        profile_path,
        NM_SETTINGS_CONNECTION_INTERFACE,
    )
    .await
    .map_err(|_| "NetworkManager 临时配置不可用".to_string())?
    .call::<_, _, ()>("Delete", &())
    .await
    .map_err(|_| "NetworkManager 无法删除临时设备热点配置".to_string())
}

pub(crate) fn delete_profile(profile_path: &str) -> Result<(), String> {
    block_on(async {
        let connection = connection().await?;
        delete_profile_with_connection(&connection, profile_path).await
    })
}

pub(crate) fn cleanup_profiles(profile_prefix: &str) -> Result<(), String> {
    block_on(async {
        let connection = connection().await?;
        let paths: Vec<OwnedObjectPath> = settings_proxy(&connection)
            .await?
            .call("ListConnections", &())
            .await
            .map_err(|_| "NetworkManager 无法读取 WiFi 配置".to_string())?;
        for path in paths {
            let profile = Proxy::new(
                &connection,
                NM_DESTINATION,
                path.as_str(),
                NM_SETTINGS_CONNECTION_INTERFACE,
            )
            .await
            .map_err(|_| "NetworkManager WiFi 配置不可用".to_string())?;
            let settings: Settings = match profile.call("GetSettings", &()).await {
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
                    .await
                    .map_err(|_| "NetworkManager 无法清理过期设备热点配置".to_string())?;
            }
        }
        Ok(())
    })
}
