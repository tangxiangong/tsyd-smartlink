use keyring::v1::{Entry, Error as KeyringError};
use zeroize::Zeroizing;

const SERVICE_NAME: &str = "com.tangxiangong.tsyd-smartlink.bluetooth-pairing";

fn entry(peripheral_id: &str) -> Result<Entry, String> {
    Entry::new(SERVICE_NAME, peripheral_id)
        .map_err(|error| format!("无法访问系统加密凭据库：{error}"))
}

pub async fn load_pairing_pin(peripheral_id: &str) -> Result<Option<Zeroizing<String>>, String> {
    let peripheral_id = peripheral_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&peripheral_id)?;
        match entry.get_password() {
            Ok(pin) => Ok(Some(Zeroizing::new(pin))),
            Err(KeyringError::NoEntry) => Ok(None),
            Err(error) => Err(format!("无法读取系统加密凭据：{error}")),
        }
    })
    .await
    .map_err(|error| format!("读取系统加密凭据任务失败：{error}"))?
}

pub async fn store_pairing_pin(peripheral_id: &str, pairing_pin: &str) -> Result<(), String> {
    let peripheral_id = peripheral_id.to_owned();
    let pairing_pin = Zeroizing::new(pairing_pin.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        entry(&peripheral_id)?
            .set_password(pairing_pin.as_str())
            .map_err(|error| format!("无法写入系统加密凭据：{error}"))
    })
    .await
    .map_err(|error| format!("写入系统加密凭据任务失败：{error}"))?
}

pub async fn delete_pairing_pin(peripheral_id: &str) -> Result<(), String> {
    let peripheral_id = peripheral_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let entry = entry(&peripheral_id)?;
        match entry.delete_credential() {
            Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(format!("无法删除系统加密凭据：{error}")),
        }
    })
    .await
    .map_err(|error| format!("删除系统加密凭据任务失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_service_name_is_stable_and_product_scoped() {
        assert_eq!(
            SERVICE_NAME,
            "com.tangxiangong.tsyd-smartlink.bluetooth-pairing"
        );
    }
}
