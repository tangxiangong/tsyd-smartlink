use std::{thread, time::Duration};

use nsh_core::{
    element::{AssetFile, AssetKind},
    prelude::*,
    runtime::UpdaterHost,
};
use nsh_updater::{Config, Manifest, notes_for, open_notes, verify};
use url::Url;

/// 开发和声明生成阶段返回资源的构建路径，发布包仅通过资源 URI 访问文件。
const fn notes_source(path: &'static str) -> Option<&'static str> {
    if cfg!(debug_assertions) || nsh_core::element::DECLARATIONS {
        Some(path)
    } else {
        None
    }
}

// 直接打包当前版本已有的双语说明，避免维护第二份正文。
pub const NOTES_ASSETS: &[AssetFile] = &[
    AssetFile {
        uri: "asset:/@smartlink-native/release-notes/zh-CN.md",
        source: notes_source(concat!(env!("OUT_DIR"), "/zh-CN.md")),
        kind: AssetKind::File,
    },
    AssetFile {
        uri: "asset:/@smartlink-native/release-notes/en.md",
        source: notes_source(concat!(env!("OUT_DIR"), "/en.md")),
        kind: AssetKind::File,
    },
];

/// 读取与当前安装版本匹配的发布说明。
#[module]
pub(crate) struct Release;

#[module]
impl Release {
    /// 从当前安装包配置的签名更新源读取本版本发布说明。
    pub(crate) async fn current_notes(
        locale: String,
        sys: System,
    ) -> Result<Option<String>, String> {
        let Some(host) = sys.updater else {
            return Ok(None);
        };
        blocking(move || current_notes(host.as_ref(), &locale))
            .await
            .map_err(|error| error.to_string())?
    }
}

fn current_notes(host: &dyn UpdaterHost, locale: &str) -> Result<Option<String>, String> {
    let Some(bytes) = host.config() else {
        return Ok(None);
    };
    let config = Config::parse(&bytes).map_err(|error| error.to_string())?;
    let config = if config.channels.contains_key("stable") {
        config.channel("stable").map_err(|error| error.to_string())?
    } else {
        config
    };
    let (Some(key), Some(signature_url)) = (config.public_key.as_deref(), config.signature_url())
    else {
        return Ok(None);
    };
    let manifest_url = config.manifest_url();
    // 发布脚本为独立签名最多退避 30 秒，再留 10 秒重读整对文件。
    let mut retry_delays = [500, 1_500, 3_000, 5_000, 10_000, 10_000, 10_000].into_iter();
    let bytes = loop {
        let bytes = get_release_metadata(host, &manifest_url)?;
        let error = match get_release_metadata(host, &signature_url) {
            Ok(signature) => match verify(key, &bytes, &signature) {
                Ok(()) => break bytes,
                Err(error @ nsh_updater::Error::Manifest(_)) => error.to_string(),
                Err(error) => return Err(error.to_string()),
            },
            Err(error) if matches!(error.as_str(), "HTTP 403" | "HTTP 404") => error,
            Err(error) => return Err(error),
        };
        let Some(delay) = retry_delays.next() else {
            return Err(error);
        };
        thread::sleep(Duration::from_millis(delay));
    };
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if manifest.id != config.id {
        return Err("Release manifest belongs to a different app".into());
    }
    if manifest.version != config.version {
        return Ok(None);
    }

    let notes = if let Some(file) = notes_for(&manifest.localized_notes, locale) {
        let url = Url::parse(&manifest_url)
            .and_then(|base| base.join(&file.url))
            .map_err(|error| error.to_string())?;
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
            return Err("Release notes require an HTTPS URL without credentials".into());
        }
        let bytes = get_release_metadata(host, url.as_str())?;
        Some(open_notes(file, bytes).map_err(|error| error.to_string())?)
    } else {
        manifest.notes
    };
    Ok(notes.filter(|notes| !notes.trim().is_empty()))
}

fn get_release_metadata(host: &dyn UpdaterHost, url: &str) -> Result<Vec<u8>, String> {
    const MAX_BYTES: usize = 1 << 20;
    let mut bytes = Vec::new();
    host.get(url, 0, &mut |_, chunk, _| {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err("Release metadata exceeds 1 MiB".into());
        }
        bytes.extend_from_slice(chunk);
        Ok(())
    })?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_core::runtime::UpdaterSink;

    const SECRET: &str = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
    const PUBLIC: &str = "iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=";
    const MANIFEST_URL: &str = "https://updates.example.test/releases/latest.json";
    const NOTES: &str = "本版本发布说明";

    struct Feed {
        manifest: Vec<u8>,
        signature: String,
        localized_notes: &'static str,
    }

    impl Feed {
        fn new(version: &str) -> Self {
            let manifest = serde_json::to_vec(&serde_json::json!({
                "id": "com.tsydmed.smartlink",
                "version": version,
                "notes": "Release notes for this version",
                "localizedNotes": {
                    "zh-CN": { "url": "zh-CN.md", "sha256": nsh_updater::sha256(NOTES.as_bytes()) }
                }
            }))
            .unwrap();
            let signature = nsh_updater::sign(SECRET, &manifest).unwrap();
            Self {
                manifest,
                signature,
                localized_notes: NOTES,
            }
        }
    }

    impl UpdaterHost for Feed {
        fn config(&self) -> Option<Vec<u8>> {
            Some(
                format!(
                    r#"{{"id":"com.tsydmed.smartlink","version":"0.6.0","url":"https://updates.example.test/ota/latest.json","channels":{{"stable":"{MANIFEST_URL}"}},"publicKey":"{PUBLIC}"}}"#
                )
                .into_bytes(),
            )
        }

        fn get(&self, url: &str, from: u64, sink: UpdaterSink<'_>) -> Result<(), String> {
            assert_eq!(from, 0);
            let bytes = match url {
                MANIFEST_URL => &self.manifest,
                "https://updates.example.test/releases/latest.json.sig" => {
                    self.signature.as_bytes()
                }
                "https://updates.example.test/releases/zh-CN.md" => self.localized_notes.as_bytes(),
                _ => return Err(format!("Unexpected release URL: {url}")),
            };
            sink(from, bytes, None)
        }
    }

    #[test]
    fn reads_localized_notes_for_installed_version() {
        let notes = current_notes(&Feed::new("0.6.0"), "zh-CN").unwrap();
        assert_eq!(notes.as_deref(), Some(NOTES));
    }

    #[test]
    fn ignores_notes_for_a_different_version() {
        assert_eq!(current_notes(&Feed::new("0.6.1"), "zh-CN").unwrap(), None);
    }

    #[test]
    fn rejects_unverified_manifest_or_notes() {
        let mut feed = Feed::new("0.6.0");
        feed.localized_notes = "不同的说明";
        assert!(current_notes(&feed, "zh-CN").is_err());

        let mut feed = Feed::new("0.6.0");
        feed.manifest.push(b' ');
        assert!(current_notes(&feed, "en").is_err());
    }
}
