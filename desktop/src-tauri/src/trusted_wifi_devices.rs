use std::{
    io::Write,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use zeroize::Zeroize;

const STORE_VERSION: u8 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrustedWifiDeviceRecord {
    pub device_id: String,
    pub advertised_name: String,
    pub alias: String,
    pub endpoint: String,
    pub product_number: Option<String>,
    #[serde(default)]
    pub profile_id: Option<u16>,
    pub last_connected_at: String,
    pub trusted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct TrustedWifiDevicesFile {
    version: u8,
    devices: Vec<TrustedWifiDeviceRecord>,
}

pub struct TrustedWifiDeviceStore {
    path: PathBuf,
}

impl TrustedWifiDeviceStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn list_trusted(&self) -> Result<Vec<TrustedWifiDeviceRecord>, String> {
        let mut devices: Vec<_> = self
            .load()?
            .devices
            .into_iter()
            .filter(|device| device.trusted)
            .collect();
        devices.sort_by(|left, right| right.last_connected_at.cmp(&left.last_connected_at));
        Ok(devices)
    }

    pub fn find_trusted(&self, device_id: &str) -> Result<TrustedWifiDeviceRecord, String> {
        self.load()?
            .devices
            .into_iter()
            .find(|device| device.trusted && device.device_id == device_id)
            .ok_or_else(|| "已配网 WiFi 设备不存在或已被忘记".to_string())
    }

    pub fn upsert(
        &self,
        mut record: TrustedWifiDeviceRecord,
    ) -> Result<TrustedWifiDeviceRecord, String> {
        validate_record(&record)?;
        record.trusted = true;
        let mut file = self.load()?;
        if record.product_number.is_none() {
            file.devices.retain(|device| {
                device.device_id == record.device_id
                    || device.product_number.is_some()
                    || device.endpoint != record.endpoint
            });
        }
        if let Some(existing) = file
            .devices
            .iter_mut()
            .find(|device| device.device_id == record.device_id)
        {
            *existing = record.clone();
        } else {
            file.devices.push(record.clone());
        }
        self.save(&file)?;
        Ok(record)
    }

    pub fn remove(&self, device_id: &str) -> Result<bool, String> {
        let mut file = self.load()?;
        let previous_len = file.devices.len();
        file.devices.retain(|device| device.device_id != device_id);
        if file.devices.len() == previous_len {
            return Ok(false);
        }
        self.save(&file)?;
        Ok(true)
    }

    fn load(&self) -> Result<TrustedWifiDevicesFile, String> {
        let raw = match std::fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(TrustedWifiDevicesFile {
                    version: STORE_VERSION,
                    devices: Vec::new(),
                });
            }
            Err(error) => return Err(format!("无法读取已配网 WiFi 设备：{error}")),
        };
        let file: TrustedWifiDevicesFile = serde_json::from_str(&raw)
            .map_err(|error| format!("已配网 WiFi 设备记录损坏：{error}"))?;
        if file.version != STORE_VERSION {
            return Err("已配网 WiFi 设备记录版本不受支持".to_string());
        }
        Ok(file)
    }

    fn save(&self, file: &TrustedWifiDevicesFile) -> Result<(), String> {
        let raw = serde_json::to_string_pretty(file)
            .map_err(|error| format!("无法编码已配网 WiFi 设备：{error}"))?;
        write_atomically(&self.path, raw.as_bytes())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustWifiDeviceRequest {
    #[serde(default)]
    pub device_id: Option<String>,
    pub advertised_name: String,
    pub alias: String,
    pub endpoint: String,
    pub product_number: Option<String>,
    #[serde(default)]
    pub profile_id: Option<u16>,
    pub last_connected_at: String,
    pub pairing_pin: Option<String>,
}

impl Drop for TrustWifiDeviceRequest {
    fn drop(&mut self) {
        if let Some(pairing_pin) = self.pairing_pin.as_mut() {
            pairing_pin.zeroize();
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedWifiDeviceRequest {
    pub device_id: String,
}

pub fn device_id(
    product_number: Option<&str>,
    requested_device_id: Option<&str>,
    advertised_name: &str,
) -> Result<String, String> {
    let identity = product_number
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            requested_device_id
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| advertised_name.trim());
    if identity.is_empty() {
        return Err("WiFi 设备缺少可持久化的身份".to_string());
    }
    Ok(identity.to_string())
}

#[tauri::command]
pub fn wifi_trusted_devices(
    app: AppHandle,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<Vec<TrustedWifiDeviceRecord>, String> {
    crate::diagnostic_log::operation_sync("wifi_trusted_devices", diagnostic_context, true, || {
        crate::trusted_wifi_device_store(&app)?.list_trusted()
    })
}

#[tauri::command]
pub async fn wifi_trust_device(
    app: AppHandle,
    mut request: TrustWifiDeviceRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<TrustedWifiDeviceRecord, String> {
    crate::diagnostic_log::operation("wifi_trust_device", diagnostic_context, false, async {
        let device_id = device_id(
            request.product_number.as_deref(),
            request.device_id.as_deref(),
            &request.advertised_name,
        )?;
        let record = TrustedWifiDeviceRecord {
            device_id: device_id.clone(),
            advertised_name: request.advertised_name.trim().to_string(),
            alias: request.alias.trim().to_string(),
            endpoint: request.endpoint.trim().to_string(),
            product_number: request
                .product_number
                .take()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty()),
            profile_id: request.profile_id,
            last_connected_at: std::mem::take(&mut request.last_connected_at),
            trusted: true,
        };
        validate_record(&record)?;

        let provided_pin = request.pairing_pin.as_deref().filter(|pin| !pin.is_empty());
        let previous_pin = crate::trusted_wifi_credentials::load_pairing_pin(&device_id).await?;
        if let Some(pin) = provided_pin {
            validate_pairing_pin(pin)?;
            crate::trusted_wifi_credentials::store_pairing_pin(&device_id, pin).await?;
        } else if previous_pin.is_none() {
            return Err("PAIRING_PIN_REQUIRED:此 App 尚未保存该设备的 WiFi PIN".to_string());
        }

        match crate::trusted_wifi_device_store(&app)?.upsert(record) {
            Ok(record) => Ok(record),
            Err(error) => {
                if provided_pin.is_some() {
                    if let Some(previous_pin) = previous_pin {
                        let _ = crate::trusted_wifi_credentials::store_pairing_pin(
                            &device_id,
                            previous_pin.as_str(),
                        )
                        .await;
                    } else {
                        let _ =
                            crate::trusted_wifi_credentials::delete_pairing_pin(&device_id).await;
                    }
                }
                Err(error)
            }
        }
    })
    .await
}

#[tauri::command]
pub async fn wifi_forget_trusted_device(
    app: AppHandle,
    request: TrustedWifiDeviceRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation(
        "wifi_forget_trusted_device",
        diagnostic_context,
        false,
        async {
            let device_id = request.device_id.trim();
            let store = crate::trusted_wifi_device_store(&app)?;
            let record = store.find_trusted(device_id)?;
            store.remove(device_id)?;
            match crate::trusted_wifi_credentials::delete_pairing_pin(device_id).await {
                Ok(()) => Ok(()),
                Err(credential) => match store.upsert(record) {
                    Ok(_) => Err(credential),
                    Err(metadata) => Err(format!("{credential}；恢复设备信任记录失败：{metadata}")),
                },
            }
        },
    )
    .await
}

fn validate_pairing_pin(pairing_pin: &str) -> Result<(), String> {
    if pairing_pin.len() == 6 && pairing_pin.bytes().all(|byte| byte.is_ascii_digit()) {
        Ok(())
    } else {
        Err("WiFi 密码错误".to_string())
    }
}

fn validate_record(record: &TrustedWifiDeviceRecord) -> Result<(), String> {
    if !matches!(record.profile_id, Some(1..=3)) {
        return Err("WiFi 设备缺少有效的协议类型，请重新选择设备".to_string());
    }
    if record.device_id.trim().is_empty()
        || record.advertised_name.trim().is_empty()
        || record.alias.trim().is_empty()
        || record
            .endpoint
            .trim()
            .parse::<std::net::SocketAddr>()
            .is_err()
        || record.last_connected_at.trim().is_empty()
    {
        return Err("已配网 WiFi 设备记录不完整".to_string());
    }
    Ok(())
}

fn write_atomically(path: &Path, raw: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or_else(|| "已配网 WiFi 设备记录路径无效".to_string())?;
    std::fs::create_dir_all(parent)
        .map_err(|error| format!("无法创建已配网 WiFi 设备目录：{error}"))?;
    let mut temp_name = path
        .file_name()
        .ok_or_else(|| "已配网 WiFi 设备记录路径无效".to_string())?
        .to_os_string();
    temp_name.push(format!(".{}.tmp", std::process::id()));
    let temp_path = path.with_file_name(temp_name);
    let mut temp_file = std::fs::File::create(&temp_path)
        .map_err(|error| format!("无法创建已配网 WiFi 设备临时文件：{error}"))?;
    temp_file
        .write_all(raw)
        .map_err(|error| format!("无法写入已配网 WiFi 设备：{error}"))?;
    temp_file
        .sync_all()
        .map_err(|error| format!("无法同步已配网 WiFi 设备：{error}"))?;
    drop(temp_file);
    std::fs::rename(&temp_path, path)
        .map_err(|error| format!("无法替换已配网 WiFi 设备记录：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_store(name: &str) -> (PathBuf, TrustedWifiDeviceStore) {
        let dir = std::env::temp_dir().join(format!(
            "tsyd-smartlink-wifi-trust-{name}-{}",
            uuid::Uuid::new_v4()
        ));
        let path = dir.join("trusted-wifi-devices.json");
        (dir, TrustedWifiDeviceStore::new(path))
    }

    fn record(device_id: &str, endpoint: &str) -> TrustedWifiDeviceRecord {
        TrustedWifiDeviceRecord {
            device_id: device_id.to_string(),
            advertised_name: device_id.to_string(),
            alias: "急救室设备".to_string(),
            endpoint: endpoint.to_string(),
            product_number: Some(device_id.to_string()),
            profile_id: Some(1),
            last_connected_at: "2026-08-15T15:30:00.000Z".to_string(),
            trusted: true,
        }
    }

    #[test]
    fn upsert_rejects_missing_or_invalid_profile_without_writing() {
        let (dir, store) = test_store("invalid-profile");
        for profile_id in [None, Some(0), Some(4)] {
            let mut device = record("TS-1002CH", "192.168.1.44:18080");
            device.product_number = None;
            device.profile_id = profile_id;
            assert!(store.upsert(device).unwrap_err().contains("协议类型"));
            assert!(!store.path.exists());
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn list_trusted_returns_empty_when_store_is_missing() {
        let (dir, store) = test_store("missing");
        let devices = store.list_trusted().unwrap();
        let _ = std::fs::remove_dir_all(dir);
        assert!(devices.is_empty());
    }

    #[test]
    fn upsert_persists_alias_and_endpoint() {
        let (dir, store) = test_store("upsert");
        store
            .upsert(record("TS-3003E01234567", "192.168.1.44:18080"))
            .unwrap();
        let loaded = store.find_trusted("TS-3003E01234567").unwrap();
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(loaded.alias, "急救室设备");
        assert_eq!(loaded.endpoint, "192.168.1.44:18080");
    }

    #[test]
    fn upsert_replaces_stale_endpoint_for_same_device() {
        let (dir, store) = test_store("replace-endpoint");
        store
            .upsert(record("TS-3003E01234567", "192.168.1.44:18080"))
            .unwrap();
        store
            .upsert(record("TS-3003E01234567", "192.168.1.91:18080"))
            .unwrap();
        let loaded = store.list_trusted().unwrap();
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].endpoint, "192.168.1.91:18080");
    }

    #[test]
    fn remove_forgets_only_selected_wifi_device() {
        let (dir, store) = test_store("remove");
        store
            .upsert(record("TS-3003E00000001", "192.168.1.44:18080"))
            .unwrap();
        store
            .upsert(record("TS-3003E00000002", "192.168.1.45:18080"))
            .unwrap();
        store.remove("TS-3003E00000001").unwrap();
        let loaded = store.list_trusted().unwrap();
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(loaded[0].device_id, "TS-3003E00000002");
    }

    #[test]
    fn device_id_prefers_product_number_over_softap_name() {
        assert_eq!(
            device_id(
                Some("TS-3003E01234567"),
                Some("192.168.1.25:18080"),
                "TS-3003E76543210",
            )
            .unwrap(),
            "TS-3003E01234567"
        );
    }

    #[test]
    fn device_id_uses_explicit_lan_identity_before_display_name() {
        assert_eq!(
            device_id(None, Some("192.168.1.25:18080"), "TS-3003E").unwrap(),
            "192.168.1.25:18080",
        );
    }

    #[test]
    fn upsert_coalesces_legacy_unnumbered_records_at_the_same_endpoint() {
        let (dir, store) = test_store("coalesce-unnumbered");
        let mut legacy = record("TS-3003E", "192.168.1.25:18080");
        legacy.product_number = None;
        store.upsert(legacy).unwrap();

        let mut current = record("192.168.1.25:18080", "192.168.1.25:18080");
        current.product_number = None;
        current.advertised_name = "TS-3003E".to_string();
        store.upsert(current.clone()).unwrap();

        let loaded = store.list_trusted().unwrap();
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(loaded, vec![current]);
    }
}
