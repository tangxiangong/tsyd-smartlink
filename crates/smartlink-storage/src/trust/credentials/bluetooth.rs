//! 使用系统凭据库读写蓝牙设备的配对 PIN。

use crate::trust::bluetooth::Store;
use zeroize::Zeroizing;

pub(in crate::trust) const SERVICE_NAME: &str = "com.tsydmed.smartlink.bluetooth-pairing";

pub async fn load_pairing_pin(id: &str) -> Result<Option<Zeroizing<String>>, String> {
    Store::in_app_data()?
        .with_pin(id, |_, pin| pin.load())
        .await
}

pub async fn store_pairing_pin(id: &str, pairing_pin: &str) -> Result<(), String> {
    let value = Zeroizing::new(pairing_pin.to_owned());
    Store::in_app_data()?
        .with_pin(id, move |_, pin| pin.set(Some(value.as_str())))
        .await
}

pub async fn delete_pairing_pin(id: &str) -> Result<(), String> {
    Store::in_app_data()?
        .with_pin(id, |_, pin| pin.set(None))
        .await
}

pub async fn invalidate_pairing_pin(id: &str, rejected: &str) -> Result<(), String> {
    let rejected = Zeroizing::new(rejected.to_owned());
    Store::in_app_data()?
        .with_pin(id, move |_, pin| {
            if pin.load()?.as_deref() == Some(&rejected) {
                pin.set(None)?;
            }
            Ok(())
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_service_name_is_stable_and_product_scoped() {
        assert_eq!(SERVICE_NAME, "com.tsydmed.smartlink.bluetooth-pairing");
    }
}
