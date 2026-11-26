//! 读写已信任蓝牙设备的台账，配对 PIN 由系统凭据库保管。

use std::io::Write;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub peripheral_id: String,
    pub advertised_name: String,
    pub alias: String,
    pub last_connected_at: String,
    pub trusted: bool,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: u8,
    pub devices: Vec<Record>,
}

pub struct Store {
    path: std::path::PathBuf,
}

impl Store {
    pub(super) async fn with_pin<T: Send + 'static>(
        self,
        id: &str,
        operation: impl FnOnce(&Self, &super::credentials::PairingPin) -> Result<T, String>
        + Send
        + 'static,
    ) -> Result<T, String> {
        let id = id.to_owned();
        tokio::task::spawn_blocking(move || {
            super::with_ledger_lock(&self.path, || {
                let pin = super::credentials::PairingPin::open(
                    super::credentials::bluetooth::SERVICE_NAME,
                    &id,
                )?;
                operation(&self, &pin)
            })
        })
        .await
        .map_err(|e| format!("设备信任记录操作失败：{e}"))?
    }

    pub async fn remember(
        self,
        record: Record,
        pairing_pin: &str,
        provided: bool,
    ) -> Result<(), String> {
        let value = zeroize::Zeroizing::new(pairing_pin.to_owned());
        let id = record.peripheral_id.clone();
        self.with_pin(&id, move |store, pin| {
            if provided {
                pin.update_with(Some(value.as_str()), || store.upsert_locked(record))?;
            } else {
                if !store.load()?.devices.iter().any(|existing| {
                    existing.trusted && existing.peripheral_id == record.peripheral_id
                }) || pin.load()?.as_deref() != Some(&value)
                {
                    return Err(
                        "PAIRING_PIN_REQUIRED:已保存的蓝牙信任记录已变化，请重新配对".to_string(),
                    );
                }
                store.upsert_locked(record)?;
            }
            Ok(())
        })
        .await
    }

    pub async fn forget(self, id: &str) -> Result<(), String> {
        let peripheral_id = id.to_owned();
        self.with_pin(id, move |store, pin| {
            pin.update_with(None, || store.remove_locked(&peripheral_id).map(|_| ()))
        })
        .await
    }

    pub async fn trusted_pin(self, id: &str) -> Result<Option<zeroize::Zeroizing<String>>, String> {
        let peripheral_id = id.to_owned();
        self.with_pin(id, move |store, pin| {
            if store
                .load()?
                .devices
                .iter()
                .any(|record| record.trusted && record.peripheral_id == peripheral_id)
            {
                pin.load()
            } else {
                Ok(None)
            }
        })
        .await
    }

    /// 定位应用数据目录下的蓝牙信任台账。
    pub fn in_app_data() -> Result<Self, String> {
        let path = super::data_dir()
            .map_err(|error| format!("无法定位蓝牙绑定记录目录：{error}"))?
            .join("trusted-devices.json");
        Ok(Self::new(path))
    }

    pub fn new(path: std::path::PathBuf) -> Self {
        Self { path }
    }

    pub fn load(&self) -> Result<Snapshot, String> {
        let raw = match std::fs::read_to_string(&self.path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Snapshot {
                    version: 1,
                    devices: Vec::new(),
                });
            }
            Err(error) => return Err(format!("无法读取蓝牙绑定记录：{error}")),
        };
        serde_json::from_str(&raw).map_err(|error| format!("无法解析蓝牙绑定记录：{error}"))
    }

    pub fn list_trusted(&self) -> Result<Vec<Record>, String> {
        let mut devices: Vec<_> = self
            .load()?
            .devices
            .into_iter()
            .filter(|device| device.trusted)
            .collect();
        devices.sort_by(|left, right| right.last_connected_at.cmp(&left.last_connected_at));
        Ok(devices)
    }

    pub fn upsert(&self, record: Record) -> Result<Snapshot, String> {
        super::with_ledger_lock(&self.path, || self.upsert_locked(record))
    }

    fn upsert_locked(&self, record: Record) -> Result<Snapshot, String> {
        let mut file = self.load()?;
        if let Some(existing) = file
            .devices
            .iter_mut()
            .find(|device| device.peripheral_id == record.peripheral_id)
        {
            *existing = record;
        } else {
            file.devices.push(record);
        }

        let raw = serde_json::to_string_pretty(&file)
            .map_err(|error| format!("无法编码蓝牙绑定记录：{error}"))?;
        self.write_atomically(&raw)?;
        Ok(file)
    }

    pub fn remove(&self, peripheral_id: &str) -> Result<bool, String> {
        super::with_ledger_lock(&self.path, || self.remove_locked(peripheral_id))
    }

    fn remove_locked(&self, peripheral_id: &str) -> Result<bool, String> {
        let mut file = self.load()?;
        let original_len = file.devices.len();
        file.devices
            .retain(|device| device.peripheral_id != peripheral_id);
        if file.devices.len() == original_len {
            return Ok(false);
        }

        let raw = serde_json::to_string_pretty(&file)
            .map_err(|error| format!("无法编码蓝牙绑定记录：{error}"))?;
        self.write_atomically(&raw)?;
        Ok(true)
    }

    fn write_atomically(&self, raw: &str) -> Result<(), String> {
        if let Some(parent) = self
            .path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
        {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建蓝牙绑定记录目录：{error}"))?;
        }

        let temp_path = self.temp_path();
        let mut temp_file = std::fs::File::create(&temp_path)
            .map_err(|error| format!("无法创建蓝牙绑定记录临时文件：{error}"))?;
        temp_file
            .write_all(raw.as_bytes())
            .map_err(|error| format!("无法写入蓝牙绑定记录临时文件：{error}"))?;
        temp_file
            .sync_all()
            .map_err(|error| format!("无法同步蓝牙绑定记录临时文件：{error}"))?;
        drop(temp_file);

        std::fs::rename(&temp_path, &self.path).map_err(|error| {
            std::fs::remove_file(&temp_path).ok();
            format!("无法替换蓝牙绑定记录：{error}")
        })
    }

    fn temp_path(&self) -> std::path::PathBuf {
        let file_name = self
            .path
            .file_name()
            .unwrap_or_else(|| std::ffi::OsStr::new("trusted-devices.json"));
        let mut temp_file_name = file_name.to_os_string();
        temp_file_name.push(format!(".{}.tmp", std::process::id()));
        self.path.with_file_name(temp_file_name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "trusted-devices-{}-{}-{}",
            std::process::id(),
            name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sample_record(peripheral_id: &str, alias: &str) -> Record {
        Record {
            peripheral_id: peripheral_id.to_string(),
            advertised_name: "通盛易达-心肺复苏机".to_string(),
            alias: alias.to_string(),
            last_connected_at: "2026-06-12T15:30:00+08:00".to_string(),
            trusted: true,
        }
    }

    #[test]
    fn load_returns_empty_v1_file_when_missing() {
        let dir = test_dir("missing");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path);

        let loaded = store.load().unwrap();

        assert_eq!(
            loaded,
            Snapshot {
                version: 1,
                devices: Vec::new(),
            }
        );

        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn load_returns_read_error_when_metadata_access_is_denied() {
        use std::os::unix::fs::PermissionsExt;

        let dir = test_dir("permission-denied");
        let path = dir.join("trusted-devices.json");
        let original_permissions = std::fs::metadata(&dir).unwrap().permissions();
        let store = Store::new(path);

        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        let result = store.load();
        std::fs::set_permissions(&dir, original_permissions).unwrap();

        let error = result.unwrap_err();
        assert!(error.contains("无法读取蓝牙绑定记录"));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn saves_and_loads_trusted_device_without_pin_or_sync_time() {
        let dir = test_dir("roundtrip");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path.clone());
        let record = sample_record("peripheral-1", "急诊室 1 号机");

        store.upsert(record.clone()).unwrap();
        let loaded = store.load().unwrap();

        assert_eq!(loaded.version, 1);
        assert_eq!(loaded.devices, vec![record]);

        let raw = std::fs::read_to_string(path).unwrap();
        assert!(!raw.contains("pin"));
        assert!(!raw.contains("sync"));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn upsert_replaces_record_with_same_peripheral_id() {
        let dir = test_dir("replace");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path);
        let original = sample_record("peripheral-1", "急诊室 1 号机");
        let replacement = sample_record("peripheral-1", "ICU 2 号机");

        store.upsert(original).unwrap();
        let saved = store.upsert(replacement.clone()).unwrap();

        assert_eq!(saved.devices, vec![replacement]);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn list_trusted_returns_only_trusted_devices_in_recent_order() {
        let dir = test_dir("list-trusted");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path);
        let older = sample_record("peripheral-1", "急诊室 1 号机");
        let mut newer = sample_record("peripheral-2", "ICU 2 号机");
        newer.last_connected_at = "2026-06-13T15:30:00+08:00".to_string();
        let mut untrusted = sample_record("peripheral-3", "未信任设备");
        untrusted.trusted = false;

        store.upsert(older.clone()).unwrap();
        store.upsert(newer.clone()).unwrap();
        store.upsert(untrusted).unwrap();

        assert_eq!(store.list_trusted().unwrap(), vec![newer, older]);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn remove_deletes_only_the_matching_peripheral() {
        let dir = test_dir("remove");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path);
        let retained = sample_record("peripheral-2", "ICU 2 号机");

        store
            .upsert(sample_record("peripheral-1", "急诊室 1 号机"))
            .unwrap();
        store.upsert(retained.clone()).unwrap();

        assert!(store.remove("peripheral-1").unwrap());
        assert_eq!(store.load().unwrap().devices, vec![retained]);

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn remove_returns_false_when_peripheral_is_not_trusted() {
        let dir = test_dir("remove-missing");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path);

        assert!(!store.remove("peripheral-1").unwrap());

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn load_returns_error_for_malformed_json() {
        let dir = test_dir("malformed");
        let path = dir.join("trusted-devices.json");
        std::fs::write(&path, "{ not-json").unwrap();
        let store = Store::new(path);

        let error = store.load().unwrap_err();

        assert!(error.contains("无法解析蓝牙绑定记录"));

        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn serialized_json_uses_camel_case_keys_without_pin_or_sync_fields() {
        let dir = test_dir("json-shape");
        let path = dir.join("trusted-devices.json");
        let store = Store::new(path.clone());

        store
            .upsert(sample_record("peripheral-1", "急诊室 1 号机"))
            .unwrap();
        let raw = std::fs::read_to_string(path).unwrap();
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
        let device = json["devices"][0].as_object().unwrap();

        assert!(device.contains_key("peripheralId"));
        assert!(device.contains_key("advertisedName"));
        assert!(device.contains_key("lastConnectedAt"));
        assert!(!raw.contains("peripheral_id"));
        assert!(!raw.contains("advertised_name"));
        assert!(!raw.contains("last_connected_at"));
        assert!(!raw.contains("pin"));
        assert!(!raw.contains("sync"));

        std::fs::remove_dir_all(dir).ok();
    }
}
