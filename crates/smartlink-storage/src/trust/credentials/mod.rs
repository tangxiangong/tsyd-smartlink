//! 按连接方式隔离系统凭据条目。

pub mod bluetooth;
pub mod onboarding;
mod store;
pub mod wifi;

use zeroize::Zeroizing;

pub(super) struct PairingPin(store::Entry);

impl PairingPin {
    pub(super) fn open(service: &str, id: &str) -> Result<Self, String> {
        store::open(service, id)
            .map(Self)
            .map_err(|e| format!("无法访问系统加密凭据库：{e}"))
    }

    pub(super) fn load(&self) -> Result<Option<Zeroizing<String>>, String> {
        match self.0.get_password() {
            Ok(pin) => Ok(Some(Zeroizing::new(pin))),
            Err(store::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("无法读取系统加密凭据：{e}")),
        }
    }

    pub(super) fn set(&self, pin: Option<&str>) -> Result<(), String> {
        if let Some(pin) = pin {
            return self
                .0
                .set_password(pin)
                .map_err(|e| format!("无法写入系统加密凭据：{e}"));
        }
        match self.0.delete_credential() {
            Ok(()) | Err(store::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("无法删除系统加密凭据：{e}")),
        }
    }

    pub(super) fn update_with<T>(
        &self,
        new: Option<&str>,
        commit: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let old = self.load()?;
        if old.as_ref().map(|pin| pin.as_str()) == new {
            return commit();
        }
        self.set(new)?;
        commit().map_err(
            |error| match self.set(old.as_ref().map(|pin| pin.as_str())) {
                Ok(()) => error,
                Err(rollback) => format!("{error}；恢复原配对凭据失败：{rollback}"),
            },
        )
    }
}
