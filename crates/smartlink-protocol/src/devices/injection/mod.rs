//! 注射泵通道记录及详情帧。
pub(crate) mod archive;
mod detail;
pub use detail::{InjectionLogDetail, InjectionLogDetailDto};
pub(crate) mod serial;
pub const PROFILE_ID: u16 = 3;
pub(super) fn matches_model(identity: &str) -> bool {
    ["TS-1002A", "TS-1002B", "TS-1002C"].iter().any(|prefix| {
        identity.strip_prefix(prefix).is_some_and(|suffix| {
            let suffix = suffix.strip_prefix('H').unwrap_or(suffix);
            suffix.is_empty() || (suffix.len() == 8 && suffix.bytes().all(|b| b.is_ascii_digit()))
        })
    })
}
