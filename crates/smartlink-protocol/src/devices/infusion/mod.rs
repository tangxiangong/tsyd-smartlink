//! 输液泵历史记录和操作报警目录。
pub(crate) mod archive;
pub(crate) mod serial;
pub const PROFILE_ID: u16 = 2;
pub(crate) const LOG_MODULE_COUNT: usize = 2;
pub(super) fn matches_model(identity: &str) -> bool {
    identity.starts_with("TS-1003A") || identity.starts_with("TS-1003B")
}
