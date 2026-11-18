use nsh_core::element::{AssetFile, AssetKind};

// 直接打包当前版本已有的双语说明，避免维护第二份正文。
pub const NOTES_ASSETS: &[AssetFile] = &[
    AssetFile {
        uri: "asset:/@smartlink-native/release-notes/zh-CN.md",
        source: concat!(env!("OUT_DIR"), "/zh-CN.md"),
        kind: AssetKind::File,
    },
    AssetFile {
        uri: "asset:/@smartlink-native/release-notes/en.md",
        source: concat!(env!("OUT_DIR"), "/en.md"),
        kind: AssetKind::File,
    },
];
