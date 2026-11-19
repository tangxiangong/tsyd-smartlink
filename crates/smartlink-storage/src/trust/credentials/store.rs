//! 选择当前平台的系统凭据库：桌面使用 keyring 的默认存储，iOS 使用钥匙串的受保护数据存储，Android 使用 Keystore 加密的私有存储。

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub(super) use keyring::v1::{Entry, Error};
#[cfg(any(target_os = "ios", target_os = "android"))]
pub(super) use keyring_core::{Entry, Error};

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub(super) fn open(service: &str, user: &str) -> Result<Entry, Error> {
    Entry::new(service, user)
}

#[cfg(any(target_os = "ios", target_os = "android"))]
pub(super) fn open(service: &str, user: &str) -> Result<Entry, Error> {
    use std::sync::LazyLock;

    static STORE: LazyLock<Result<(), String>> = LazyLock::new(|| {
        #[cfg(target_os = "ios")]
        let store = apple_native_keyring_store::protected::Store::new();
        #[cfg(target_os = "android")]
        let store = android_native_keyring_store::Store::new();
        store
            .map(|store| keyring_core::set_default_store(store))
            .map_err(|error| error.to_string())
    });
    if STORE.is_err() {
        return Err(Error::NoDefaultStore);
    }
    Entry::new(service, user)
}
