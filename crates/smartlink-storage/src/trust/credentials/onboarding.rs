//! Wi-Fi network credentials use a separate keyring namespace from device pairing PINs.
use super::store::Error;
#[cfg(not(test))]
use super::store::{Entry, open};
#[cfg(test)]
use keyring_core::Entry;

#[cfg(test)]
fn open(service: &str, account: &str) -> Result<Entry, Error> {
    use std::sync::{Arc, LazyLock};
    static STORE: LazyLock<Arc<keyring_core::CredentialStore>> =
        LazyLock::new(|| keyring_core::mock::Store::new().unwrap());
    Entry::new_in_store_with_modifiers(&STORE, service, account, &Default::default())
}
use zeroize::Zeroizing;

const SERVICE: &str = "com.tsydmed.smartlink.wifi-onboarding";

// Preserve the exact SSID bytes, including spaces and case.
fn account(ssid: &str) -> String {
    ssid.bytes().map(|byte| format!("{byte:02x}")).collect()
}

async fn access<T: Send + 'static>(
    ssid: &str,
    operation: impl FnOnce(Entry) -> Result<T, Error> + Send + 'static,
) -> Result<T, &'static str> {
    let account = account(ssid);
    tokio::task::spawn_blocking(move || open(SERVICE, &account).and_then(operation))
        .await
        .map_err(|_| "Wi-Fi credential store unavailable")?
        .map_err(|_| "Wi-Fi credential store unavailable")
}

pub async fn load(ssid: &str) -> Result<Option<Zeroizing<String>>, &'static str> {
    access(ssid, |entry| match entry.get_password() {
        Ok(password) => Ok(Some(Zeroizing::new(password))),
        Err(Error::NoEntry) => Ok(None),
        Err(error) => Err(error),
    })
    .await
}

pub async fn save(ssid: &str, password: &str) -> Result<(), &'static str> {
    let password = Zeroizing::new(password.to_owned());
    access(ssid, move |entry| entry.set_password(&password)).await
}

pub async fn forget(ssid: &str) -> Result<(), &'static str> {
    access(ssid, |entry| match entry.delete_credential() {
        Ok(()) | Err(Error::NoEntry) => Ok(()),
        Err(error) => Err(error),
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reuse_replace_and_forget_exact_network() {
        let ssid = "Test Wi-Fi";
        assert!(load(ssid).await.unwrap().is_none());
        save(ssid, "first-test-secret").await.unwrap();
        assert_eq!(
            load(ssid).await.unwrap().unwrap().as_str(),
            "first-test-secret"
        );
        assert!(load("TEST WI-FI").await.unwrap().is_none());
        save(ssid, "second-test-secret").await.unwrap();
        assert_eq!(
            load(ssid).await.unwrap().unwrap().as_str(),
            "second-test-secret"
        );
        forget(ssid).await.unwrap();
        forget(ssid).await.unwrap();
        assert!(load(ssid).await.unwrap().is_none());
    }
}
