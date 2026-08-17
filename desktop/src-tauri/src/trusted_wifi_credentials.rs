use keyring::v1::{Entry, Error as KeyringError};
use zeroize::Zeroizing;

const SERVICE_NAME: &str = "com.tangxiangong.tsyd-smartlink.wifi-pairing";

fn entry(device_id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE_NAME, device_id)
        .map_err(|error| format!("无法访问 WiFi 系统加密凭据库：{error}"))
}

pub async fn load_pairing_pin(device_id: &str) -> Result<Option<Zeroizing<String>>, String> {
    let device_id = device_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&device_id)?;
        match entry.get_password() {
            Ok(pin) => Ok(Some(Zeroizing::new(pin))),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(error) => Err(format!("无法读取 WiFi 系统加密凭据：{error}")),
        }
    })
    .await
    .map_err(|error| format!("读取 WiFi 系统加密凭据任务失败：{error}"))?
}

pub async fn store_pairing_pin(device_id: &str, pairing_pin: &str) -> Result<(), String> {
    let device_id = device_id.to_owned();
    let pairing_pin = Zeroizing::new(pairing_pin.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        entry(&device_id)?
            .set_password(pairing_pin.as_str())
            .map_err(|error| format!("无法写入 WiFi 系统加密凭据：{error}"))
    })
    .await
    .map_err(|error| format!("写入 WiFi 系统加密凭据任务失败：{error}"))?
}

pub async fn delete_pairing_pin(device_id: &str) -> Result<(), String> {
    let device_id = device_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&device_id)?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(format!("无法删除 WiFi 系统加密凭据：{error}")),
        }
    })
    .await
    .map_err(|error| format!("删除 WiFi 系统加密凭据任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_service_is_separate_from_bluetooth() {
        assert_eq!(SERVICE_NAME, "com.tangxiangong.tsyd-smartlink.wifi-pairing");
    }
}
