//! 通过蓝牙扫描周围 Wi-Fi，并上传本次配网使用的网络凭据。

use std::{net::Ipv4Addr, time::Duration};

use serde::Serialize;
use tokio::time::timeout;

use crate::host;
use crate::wifi::onboarding::{
    WifiOnboardingErrorCode, WifiOnboardingErrorDto, WifiOnboardingErrorField,
    device_wifi_provision_error, valid_device_ipv4,
};
use smartlink_protocol::cpr::{CprFrame, FrameType};
use smartlink_protocol::device::MIN_FRAME_LEN;

use super::transport::{BLE_TRANSPARENT_WRITE_MAX_LEN, RESPONSE_RETRIES, wait_for_response};
use super::{DesktopBleSession, DesktopBleState};

const WIFI_OPERATION_TIMEOUT: Duration = Duration::from_secs(35);
const WIFI_SSID_MAX_LEN: usize = 20;
const WIFI_PASSWORD_MAX_LEN: usize = 32;

pub(super) const WIFI_CREDENTIAL_CHUNK_LEN: usize =
    BLE_TRANSPARENT_WRITE_MAX_LEN - MIN_FRAME_LEN - 1;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BleWifiNetworkDto {
    pub ssid: String,
    pub rssi: i8,
    pub channel: u8,
    pub security: u8,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BleWifiProvisionResultDto {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BleWifiProvisionError {
    HostCredentials(String),
    DeviceReported(u16),
    TimedOut,
    Transport(String),
}

impl BleWifiProvisionError {
    pub(crate) fn into_onboarding_error(self) -> WifiOnboardingErrorDto {
        match self {
            Self::HostCredentials(_) => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::HostWifiCredentialsUnavailable,
                Some(WifiOnboardingErrorField::TargetPassword),
                true,
            ),
            Self::DeviceReported(error_code) => device_wifi_provision_error(error_code),
            Self::TimedOut => WifiOnboardingErrorDto::new(
                WifiOnboardingErrorCode::TimedOut,
                Some(WifiOnboardingErrorField::Timeout),
                true,
            ),
            Self::Transport(_) => {
                WifiOnboardingErrorDto::new(WifiOnboardingErrorCode::DeviceNotReceived, None, true)
            }
        }
    }
}

impl std::fmt::Display for BleWifiProvisionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::HostCredentials(message) | Self::Transport(message) => {
                formatter.write_str(message)
            }
            Self::DeviceReported(error_code) => write!(
                formatter,
                "设备连接 WiFi 失败：{}",
                wifi_provision_error_message(*error_code)
            ),
            Self::TimedOut => formatter.write_str("等待设备连接 WiFi 超时"),
        }
    }
}

impl From<String> for BleWifiProvisionError {
    fn from(message: String) -> Self {
        Self::Transport(message)
    }
}

impl DesktopBleState {
    pub(super) async fn wifi_scan(
        &self,
        peripheral_id: &str,
    ) -> Result<Vec<BleWifiNetworkDto>, String> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| "蓝牙设备会话不存在".to_string())?;
        session.wifi_scan().await
    }

    pub(crate) async fn wifi_provision_current(
        &self,
        peripheral_id: &str,
        provided: Option<host::wifi::WifiCredentials>,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let credentials = match provided {
            Some(credentials) => credentials,
            None => host::wifi::current_wifi_credentials()
                .await
                .map_err(BleWifiProvisionError::HostCredentials)?,
        };
        self.wifi_provision_credentials(
            peripheral_id,
            &credentials.ssid,
            credentials.password.as_str(),
        )
        .await
    }

    async fn wifi_provision_credentials(
        &self,
        peripheral_id: &str,
        ssid: &str,
        password: &str,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let session = self
            .sessions
            .lock()
            .await
            .get(peripheral_id)
            .cloned()
            .ok_or_else(|| BleWifiProvisionError::Transport("蓝牙设备会话不存在".to_string()))?;
        session.wifi_provision(ssid, password).await
    }
}

impl DesktopBleSession {
    pub async fn wifi_scan(&self) -> Result<Vec<BleWifiNetworkDto>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = CprFrame::new_for_profile(profile_id, FrameType::WifiScanRequest, seq, &[])
            .map_err(|_| "无法创建 WiFi 扫描请求".to_string())?;
        let mut responses = self.responses.subscribe();
        self.write_frame(&frame).await?;

        timeout(WIFI_OPERATION_TIMEOUT, async {
            let mut payload = Vec::<u8>::new();
            let mut received = Vec::<bool>::new();
            loop {
                let response = wait_for_response(
                    &mut responses,
                    profile_id,
                    seq,
                    &[FrameType::WifiScanResult],
                )
                .await?;
                let chunk = response.payload();
                if chunk.len() < 3 {
                    return Err("设备返回的 WiFi 扫描结果长度无效".to_string());
                }
                if chunk[0] != 0 {
                    return Err("设备 WiFi 扫描失败，请重试".to_string());
                }

                let total_len = usize::from(chunk[1]);
                let offset = usize::from(chunk[2]);
                let data = &chunk[3..];
                if total_len == 0 || offset > total_len || data.len() > total_len - offset {
                    return Err("设备返回的 WiFi 扫描分片无效".to_string());
                }
                if payload.is_empty() {
                    payload.resize(total_len, 0);
                    received.resize(total_len, false);
                } else if payload.len() != total_len {
                    return Err("设备返回的 WiFi 扫描总长度发生变化".to_string());
                }
                payload[offset..offset + data.len()].copy_from_slice(data);
                received[offset..offset + data.len()].fill(true);
                if received.iter().all(|value| *value) {
                    return parse_wifi_scan_payload(&payload);
                }
            }
        })
        .await
        .map_err(|_| "等待设备 WiFi 扫描完成超时".to_string())?
    }

    pub async fn wifi_provision(
        &self,
        ssid: &str,
        password: &str,
    ) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
        let _lifecycle = self.lifecycle.lock().await;
        let ssid = ssid.as_bytes();
        let password = password.as_bytes();
        validate_wifi_credentials(ssid, password)?;

        self.send_frame_with_payload_and_wait(
            FrameType::WifiProvisionBegin,
            &[ssid.len() as u8, password.len() as u8],
            &[FrameType::Ack],
            RESPONSE_RETRIES,
        )
        .await?;

        let mut credentials = Vec::with_capacity(ssid.len() + password.len());
        credentials.extend_from_slice(ssid);
        credentials.extend_from_slice(password);
        for (offset, chunk) in credentials.chunks(WIFI_CREDENTIAL_CHUNK_LEN).enumerate() {
            let byte_offset = offset * WIFI_CREDENTIAL_CHUNK_LEN;
            let mut payload = Vec::with_capacity(chunk.len() + 1);
            payload.push(byte_offset as u8);
            payload.extend_from_slice(chunk);
            self.send_frame_with_payload_and_wait(
                FrameType::WifiProvisionChunk,
                &payload,
                &[FrameType::Ack],
                RESPONSE_RETRIES,
            )
            .await?;
        }

        let seq = self.next_seq().await;
        let profile_id = self.inner.lock().await.profile_id;
        let frame = CprFrame::new_for_profile(profile_id, FrameType::WifiProvisionCommit, seq, &[])
            .map_err(|_| "无法创建 WiFi 配网提交请求".to_string())?;
        let mut responses = self.responses.subscribe();
        self.write_frame(&frame).await?;
        let response = timeout(
            WIFI_OPERATION_TIMEOUT,
            wait_for_response(
                &mut responses,
                profile_id,
                seq,
                &[FrameType::WifiProvisionResult],
            ),
        )
        .await
        .map_err(|_| BleWifiProvisionError::TimedOut)??;
        parse_wifi_provision_result(response.payload())
    }
}

fn validate_wifi_credentials(ssid: &[u8], password: &[u8]) -> Result<(), String> {
    if ssid.is_empty() || ssid.len() > WIFI_SSID_MAX_LEN {
        return Err(format!(
            "WiFi 名称必须为 1–{WIFI_SSID_MAX_LEN} 个 UTF-8 字节"
        ));
    }
    if password.len() > WIFI_PASSWORD_MAX_LEN {
        return Err(format!(
            "WiFi 密码不能超过 {WIFI_PASSWORD_MAX_LEN} 个 UTF-8 字节"
        ));
    }
    if ssid.iter().chain(password).any(u8::is_ascii_control) {
        return Err("WiFi 名称和密码不能包含控制字符".to_string());
    }
    Ok(())
}

fn parse_wifi_scan_payload(payload: &[u8]) -> Result<Vec<BleWifiNetworkDto>, String> {
    let Some(&count) = payload.first() else {
        return Err("设备返回了空的 WiFi 扫描结果".to_string());
    };
    let mut cursor = 1usize;
    let mut networks = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        if cursor + 4 > payload.len() {
            return Err("设备返回的 WiFi 扫描记录被截断".to_string());
        }
        let ssid_len = usize::from(payload[cursor]);
        let rssi = payload[cursor + 1] as i8;
        let channel = payload[cursor + 2];
        let security = payload[cursor + 3];
        cursor += 4;
        if ssid_len == 0 || cursor + ssid_len > payload.len() {
            return Err("设备返回的 WiFi 名称长度无效".to_string());
        }
        let ssid = String::from_utf8(payload[cursor..cursor + ssid_len].to_vec())
            .map_err(|_| "设备返回的 WiFi 名称不是有效 UTF-8".to_string())?;
        cursor += ssid_len;
        networks.push(BleWifiNetworkDto {
            ssid,
            rssi,
            channel,
            security,
        });
    }
    Ok(networks)
}

fn parse_wifi_provision_result(
    payload: &[u8],
) -> Result<BleWifiProvisionResultDto, BleWifiProvisionError> {
    if payload.len() != 9 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 配网结果长度无效".to_string(),
        ));
    }
    if payload[0] > 1 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 配网结果状态无效".to_string(),
        ));
    }
    let error_code = u16::from_le_bytes([payload[1], payload[2]]);
    if payload[0] != 0 {
        return Err(BleWifiProvisionError::DeviceReported(error_code));
    }
    let address = Ipv4Addr::new(payload[3], payload[4], payload[5], payload[6]);
    if !valid_device_ipv4(address) {
        return Err(BleWifiProvisionError::Transport(
            "设备未返回有效的 WiFi 地址".to_string(),
        ));
    }
    let port = u16::from_le_bytes([payload[7], payload[8]]);
    if port == 0 {
        return Err(BleWifiProvisionError::Transport(
            "设备返回的 WiFi 服务端口无效".to_string(),
        ));
    }
    Ok(BleWifiProvisionResultDto {
        host: address.to_string(),
        port,
    })
}

fn wifi_provision_error_message(error_code: u16) -> &'static str {
    match error_code {
        45 => "WiFi 名称或密码不正确",
        64 => "设备 WiFi 模组尚未就绪",
        65 => "设备 WiFi 工作模式不支持接入网络",
        66 | 0x0106 => "WiFi 关联失败，请确认热点密码或热点兼容性",
        67 => "设备已连接 WiFi，但未获取到网络地址",
        68 => "设备无法识别目标 WiFi 的加密方式",
        69 => "设备未扫描到目标 WiFi，请确认热点已开启 2.4 GHz 或兼容模式",
        70 => "设备启动 WiFi 扫描失败",
        0x0101 => "设备 WiFi 模组发送数据失败",
        0x0102 => "设备 WiFi 模组接收数据失败",
        0x0103 => "设备无法生成 WiFi 连接指令",
        0x0104 => "设备 WiFi 模组响应无效",
        0x0105 => "等待设备 WiFi 模组响应超时",
        0x0107 => "WiFi 连接操作已被新的设置替换",
        _ => "设备 WiFi 模组报告连接失败",
    }
}

#[cfg(test)]
mod tests {
    //! 验证 BLE 配网帧的结构及设备错误到配网状态的映射。

    use super::*;

    #[test]
    fn wifi_scan_payload_decodes_compact_entries() {
        let mut payload = vec![0u8; 53];
        let entries = [
            2, 4, 0xD8, 6, 5, b'T', b'e', b's', b't', 3, 0xBA, 11, 0, b'L', b'a', b'b',
        ];
        payload[..entries.len()].copy_from_slice(&entries);

        let networks = parse_wifi_scan_payload(&payload).unwrap();
        assert_eq!(networks.len(), 2);
        assert_eq!(networks[0].ssid, "Test");
        assert_eq!(networks[0].rssi, -40);
        assert_eq!(networks[0].channel, 6);
        assert_eq!(networks[1].ssid, "Lab");
        assert_eq!(networks[1].security, 0);
    }

    #[test]
    fn wifi_credentials_reject_at_control_bytes() {
        assert!(validate_wifi_credentials(b"Office", b"secret").is_ok());
        assert!(validate_wifi_credentials(b"Office\tGuest", b"secret").is_err());
        assert!(validate_wifi_credentials(b"Office", b"sec\0ret").is_err());
    }

    #[test]
    fn wifi_provision_result_requires_real_ipv4_and_port() {
        assert_eq!(
            parse_wifi_provision_result(&[0, 0, 0, 192, 168, 1, 42, 0xA0, 0x46]),
            Ok(BleWifiProvisionResultDto {
                host: "192.168.1.42".to_string(),
                port: 18080,
            })
        );
        assert!(parse_wifi_provision_result(&[0, 0, 0, 0, 0, 0, 0, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[0, 0, 0, 127, 0, 0, 1, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[0, 0, 0, 224, 0, 0, 1, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[1, 6, 1, 0, 0, 0, 0, 0xA0, 0x46]).is_err());
        assert!(parse_wifi_provision_result(&[2, 0, 0, 192, 168, 1, 42, 0xA0, 0x46]).is_err());
    }

    #[test]
    fn wifi_provision_result_explains_missing_target_network() {
        let error = parse_wifi_provision_result(&[1, 69, 0, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(69));
    }

    #[test]
    fn onboarding_preserves_missing_target_network_from_ble_result() {
        let error = BleWifiProvisionError::DeviceReported(69).into_onboarding_error();

        assert_eq!(error.code, WifiOnboardingErrorCode::TargetWifiNotFound);
    }

    #[test]
    fn wifi_provision_result_explains_association_failure() {
        let error = parse_wifi_provision_result(&[1, 66, 0, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(66));
    }

    #[test]
    fn wifi_provision_result_hides_unknown_raw_error_code() {
        let error = parse_wifi_provision_result(&[1, 0xEF, 0xBE, 0, 0, 0, 0, 0, 0]).unwrap_err();

        assert_eq!(error, BleWifiProvisionError::DeviceReported(0xBEEF));
    }
}
