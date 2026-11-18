//! 通过 Windows WLAN API 切换热点并恢复同一网卡的原网络。

use std::{ffi::c_void, mem, ptr, slice};

use windows_sys::Win32::{
    Foundation::{ERROR_ACCESS_DENIED, HANDLE},
    NetworkManagement::WiFi::{
        WLAN_API_VERSION_2_0, WLAN_AVAILABLE_NETWORK_LIST, WLAN_CONNECTION_ATTRIBUTES,
        WLAN_CONNECTION_PARAMETERS, WLAN_INTERFACE_INFO, WlanCloseHandle, WlanConnect,
        WlanDisconnect, WlanEnumInterfaces, WlanFreeMemory, WlanGetAvailableNetworkList,
        WlanOpenHandle, WlanQueryInterface, dot11_BSS_type_infrastructure,
        wlan_connection_mode_profile, wlan_connection_mode_temporary_profile,
        wlan_interface_state_connected, wlan_intf_opcode_current_connection,
    },
};
use zeroize::{Zeroize, Zeroizing};

use super::super::{NetworkSnapshot, RestoreNetwork, wlan_selection::select_wlan_interface};

const ERROR_SUCCESS: u32 = 0;
const PROFILE_ID_SEPARATOR: char = '\u{1f}';

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            WlanCloseHandle(self.0, ptr::null());
        }
    }
}

struct WlanMemory(*mut c_void);

impl Drop for WlanMemory {
    fn drop(&mut self) {
        unsafe {
            WlanFreeMemory(self.0);
        }
    }
}

fn result_code(code: u32, action: &str) -> Result<(), String> {
    (code == ERROR_SUCCESS)
        .then_some(())
        .ok_or_else(|| format!("{action}失败（Windows 错误 {code}）"))
}

fn open() -> Result<Handle, String> {
    let mut negotiated = 0;
    let mut handle = ptr::null_mut();
    result_code(
        unsafe {
            WlanOpenHandle(
                WLAN_API_VERSION_2_0,
                ptr::null(),
                &mut negotiated,
                &mut handle,
            )
        },
        "打开 Windows WiFi 服务",
    )?;
    Ok(Handle(handle))
}

fn interfaces(handle: &Handle) -> Result<Vec<WLAN_INTERFACE_INFO>, String> {
    let mut list = ptr::null_mut();
    result_code(
        unsafe { WlanEnumInterfaces(handle.0, ptr::null(), &mut list) },
        "枚举 Windows WiFi 接口",
    )?;
    let memory = WlanMemory(list.cast());
    let list = unsafe { &*list };
    let items = unsafe {
        slice::from_raw_parts(list.InterfaceInfo.as_ptr(), list.dwNumberOfItems as usize)
    }
    .to_vec();
    drop(memory);
    Ok(items)
}

fn utf16(value: &[u16]) -> String {
    let length = value
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(value.len());
    String::from_utf16_lossy(&value[..length])
}

fn wide(value: &str) -> Zeroizing<Vec<u16>> {
    let mut value = Zeroizing::new(value.encode_utf16().collect::<Vec<_>>());
    value.push(0);
    value
}

fn interface_key(interface: &WLAN_INTERFACE_INFO) -> String {
    let data = interface.InterfaceGuid.data4;
    format!(
        "{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}",
        interface.InterfaceGuid.data1,
        interface.InterfaceGuid.data2,
        interface.InterfaceGuid.data3,
        data[0],
        data[1],
        data[2],
        data[3],
        data[4],
        data[5],
        data[6],
        data[7],
    )
}

fn interface_id(interface: &WLAN_INTERFACE_INFO) -> String {
    utf16(&interface.strInterfaceDescription)
}

/// 读取接口缓存的可见网络；权限不足或接口不可用时返回空集合，由调用方兜底。
fn visible_ssids(handle: &Handle, interface: &WLAN_INTERFACE_INFO) -> Vec<String> {
    let mut list = ptr::null_mut::<WLAN_AVAILABLE_NETWORK_LIST>();
    let code = unsafe {
        WlanGetAvailableNetworkList(
            handle.0,
            &interface.InterfaceGuid,
            0,
            ptr::null(),
            &mut list,
        )
    };
    if code != ERROR_SUCCESS || list.is_null() {
        return Vec::new();
    }
    let memory = WlanMemory(list.cast());
    let list = unsafe { &*list };
    let networks =
        unsafe { slice::from_raw_parts(list.Network.as_ptr(), list.dwNumberOfItems as usize) };
    let result = networks
        .iter()
        .filter_map(|network| ssid(&network.dot11Ssid))
        .collect();
    drop(memory);
    result
}

/// 选择承载设备热点的 WLAN 接口。
///
/// `WlanEnumInterfaces` 不保证物理网卡排在前面，`dwIndex` 也不是接口选择依据；
/// 真正决定 `WlanConnect` 目标的是 `InterfaceGuid`。因此优先选择能看到目标 SSID
/// 的接口，其次排除虚拟适配器，最后才退回枚举顺序。
fn select_interface(
    handle: &Handle,
    interfaces: &[WLAN_INTERFACE_INFO],
    ssid: &str,
) -> Option<WLAN_INTERFACE_INFO> {
    let descriptions = interfaces.iter().map(interface_id).collect::<Vec<String>>();
    let visible = interfaces
        .iter()
        .map(|interface| visible_ssids(handle, interface))
        .collect::<Vec<Vec<String>>>();
    select_wlan_interface(&descriptions, &visible, ssid).map(|index| interfaces[index])
}

fn encode_profile_id(interface: &WLAN_INTERFACE_INFO, profile_name: &str) -> String {
    format!(
        "{}{PROFILE_ID_SEPARATOR}{profile_name}",
        interface_key(interface)
    )
}

fn decode_profile_id(value: &str) -> Result<(&str, &str), String> {
    value
        .split_once(PROFILE_ID_SEPARATOR)
        .ok_or_else(|| "Windows WiFi 恢复配置缺少接口标识".to_string())
}

fn ssid(value: &windows_sys::Win32::NetworkManagement::WiFi::DOT11_SSID) -> Option<String> {
    let length = usize::try_from(value.uSSIDLength).ok()?;
    let bytes = value.ucSSID.get(..length)?;
    std::str::from_utf8(bytes).ok().map(str::to_string)
}

pub(in super::super) fn platform_current_network_snapshot()
-> Result<Option<NetworkSnapshot>, String> {
    let handle = open()?;
    for interface in interfaces(&handle)? {
        if interface.isState != wlan_interface_state_connected {
            continue;
        }
        let mut size = 0;
        let mut data = ptr::null_mut();
        let code = unsafe {
            WlanQueryInterface(
                handle.0,
                &interface.InterfaceGuid,
                wlan_intf_opcode_current_connection,
                ptr::null(),
                &mut size,
                &mut data,
                ptr::null_mut(),
            )
        };
        if code == ERROR_ACCESS_DENIED {
            return Err(crate::host::wifi::wlan_access_denied_error());
        }
        if code != ERROR_SUCCESS {
            return Err(format!(
                "读取 Windows 当前 WiFi 连接失败（Windows 错误 {code}）"
            ));
        }
        let memory = WlanMemory(data);
        if (size as usize) < mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
            return Err("Windows WiFi 连接信息长度无效".to_string());
        }
        let attributes = unsafe { &*data.cast::<WLAN_CONNECTION_ATTRIBUTES>() };
        let Some(ssid) = ssid(&attributes.wlanAssociationAttributes.dot11Ssid) else {
            return Err("Windows 当前 WiFi 名称无效".to_string());
        };
        let profile_name = utf16(&attributes.strProfileName);
        let restore_id = if profile_name.is_empty() {
            String::new()
        } else {
            encode_profile_id(&interface, &profile_name)
        };
        drop(memory);
        return Ok(Some(NetworkSnapshot { ssid, restore_id }));
    }
    Ok(None)
}

fn connect(
    handle: &Handle,
    interface: &WLAN_INTERFACE_INFO,
    mode: i32,
    profile: &[u16],
    action: &str,
) -> Result<(), String> {
    let parameters = WLAN_CONNECTION_PARAMETERS {
        wlanConnectionMode: mode,
        strProfile: profile.as_ptr(),
        pDot11Ssid: ptr::null_mut(),
        pDesiredBssidList: ptr::null_mut(),
        // profile 的 connectionType 是 ESS（infrastructure）。该字段必须与
        // profile 一致；WLAN_CONNECTION_PARAMETERS 明确要求两者相同。
        dot11BssType: dot11_BSS_type_infrastructure,
        dwFlags: 0,
    };
    result_code(
        unsafe { WlanConnect(handle.0, &interface.InterfaceGuid, &parameters, ptr::null()) },
        action,
    )
}

pub(in super::super) fn platform_join_softap(
    ssid: &str,
    password: &str,
) -> Result<Option<String>, String> {
    let handle = open()?;
    let interfaces = interfaces(&handle)?;
    let interface = select_interface(&handle, &interfaces, ssid)
        .ok_or_else(|| "Windows 未找到 WiFi 接口".to_string())?;
    let profile_name = format!("TSYD SmartLink SoftAP {}", uuid::Uuid::new_v4());
    let mut profile = windows_wifi_profile(&profile_name, ssid, password);
    let profile_wide = Zeroizing::new(wide(&profile));
    profile.zeroize();
    connect(
        &handle,
        &interface,
        wlan_connection_mode_temporary_profile,
        profile_wide.as_slice(),
        "加入 Windows 设备热点",
    )?;
    Ok(Some(interface_key(&interface)))
}

pub(in super::super) fn platform_restore_network(restore: &RestoreNetwork) -> Result<(), String> {
    let handle = open()?;
    let interfaces = interfaces(&handle)?;
    if let Some(original) = restore.original.as_ref() {
        let (expected_interface, profile_name) = decode_profile_id(&original.restore_id)?;
        // 记录的是原连接所在接口的 GUID；适配器重装后 GUID 会变化，此时按原
        // SSID 重新选择，避免把原网络恢复到端口热点所用的虚拟适配器上。
        let interface = interfaces
            .iter()
            .find(|interface| interface_key(interface) == expected_interface)
            .copied()
            .or_else(|| select_interface(&handle, &interfaces, &original.ssid))
            .ok_or_else(|| "Windows 原 WiFi 接口已经不可用".to_string())?;
        let profile_name = wide(profile_name);
        return connect(
            &handle,
            &interface,
            wlan_connection_mode_profile,
            &profile_name,
            "恢复 Windows 原 WiFi 网络",
        );
    }
    let Some(expected_interface) = restore.temporary_profile_id.as_deref() else {
        return Ok(());
    };
    let interface = interfaces
        .iter()
        .find(|interface| interface_key(interface) == expected_interface)
        .ok_or_else(|| "Windows 设备热点接口已经不可用".to_string())?;
    result_code(
        unsafe { WlanDisconnect(handle.0, &interface.InterfaceGuid, ptr::null()) },
        "断开 Windows 设备热点",
    )
}

pub(in super::super) fn platform_forget_softap(_restore: &RestoreNetwork) -> Result<(), String> {
    Ok(())
}

pub(in super::super) fn platform_cleanup_stale_profiles() -> Result<(), String> {
    // WLAN 临时配置只存在于内存中，进程异常退出后系统会清除它。
    Ok(())
}

fn windows_wifi_profile(profile_name: &str, ssid: &str, password: &str) -> Zeroizing<String> {
    let escaped_password = Zeroizing::new(xml_escape(password));
    Zeroizing::new(format!(
        "<?xml version=\"1.0\"?><WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\"><name>{}</name><SSIDConfig><SSID><name>{}</name></SSID><nonBroadcast>false</nonBroadcast></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{}</keyMaterial></sharedKey></security></MSM></WLANProfile>",
        xml_escape(profile_name),
        xml_escape(ssid),
        escaped_password.as_str(),
    ))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
