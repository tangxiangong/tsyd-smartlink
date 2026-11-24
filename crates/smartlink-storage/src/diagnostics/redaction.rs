//! 过滤诊断日志中的凭据、原始数据及控制字符。

use std::{borrow::Cow, sync::LazyLock};

use serde_json::{Value, json};

// 入队前清洗系统错误和结构化字段，限制日志大小并遮蔽凭据。
static SECRET_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
    r#"(?i)((?:pairing[_-]?pin|pin|password|passwd|pwd|psk|secret|token|authorization|密码|配对码)["']?\s*[:=]\s*)(?:Some\()?\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;)}]+)"#
).expect("constant diagnostic redaction expression")
});

// Product numbers double as credentials. Keep the public model and hotspot suffix.
static DEVICE_SECRET_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"(?i)((?:TS(?:YD)?-|通盛易达-)[A-Z0-9-]*?)[0-9]{8,}|TSYD[0-9]{6,}")
        .expect("constant device identifier redaction expression")
});
const DEVICE_FIELD: &str = r"(?:(?:product|serial)[_-]?(?:number|suffix)|advertised[_-]?name|device[_-]?(?:id|name|alias)|alias|[A-Z0-9_-]*ssid)";
static DEVICE_FIELD_KEY: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(&format!(r"(?i)^{DEVICE_FIELD}$"))
        .expect("constant device identifier key expression")
});
static DEVICE_FIELD_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(&format!(
        r#"(?i)({DEVICE_FIELD}["']?\s*[:=]\s*(?:Some\()?\s*)("(?:\\.|[^"\\])*"|'[^']*'|[^\s,;]+)"#
    ))
    .expect("constant device identifier field expression")
});
static DEVICE_DIGITS: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"[0-9]{6,}").expect("constant device identifier digit expression")
});

pub(super) fn sanitize_text(text: &str) -> String {
    const PRESERVED_PATH: &str = "Log export file preserved at ";
    // The recovery path is displayed locally and must not enter diagnostic logs.
    let text = match text.split_once(PRESERVED_PATH) {
        Some((prefix, _)) => Cow::Owned(format!("{prefix}{PRESERVED_PATH}[REDACTED]")),
        None => Cow::Borrowed(text),
    };
    let redacted = SECRET_TEXT.replace_all(&text, "${1}[REDACTED]");
    let redacted = DEVICE_SECRET_TEXT.replace_all(&redacted, "${1}[REDACTED]");
    let redacted = DEVICE_FIELD_TEXT.replace_all(&redacted, |field: &regex::Captures<'_>| {
        format!(
            "{}{}",
            &field[1],
            DEVICE_DIGITS.replace_all(&field[2], "[REDACTED]")
        )
    });
    redacted
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .take(8192)
        .collect()
}
fn secret_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase().replace(['_', '-'], "");
    [
        "pin",
        "password",
        "passwd",
        "pwd",
        "psk",
        "secret",
        "token",
        "authorization",
        "payload",
        "rawframe",
    ]
    .iter()
    .any(|name| key == *name || key.ends_with(name))
}
pub(super) fn sanitize_value(value: Value) -> Value {
    sanitize_value_bounded(value, 0, &mut 16_384)
}
fn sanitize_value_bounded(value: Value, depth: usize, remaining: &mut usize) -> Value {
    if depth > 6 || *remaining == 0 {
        return json!("[TRUNCATED]");
    }
    *remaining = remaining.saturating_sub(1);
    match value {
        Value::String(text) => {
            let text: String = sanitize_text(&text).chars().take(*remaining).collect();
            *remaining = remaining.saturating_sub(text.len());
            Value::String(text)
        }
        Value::Object(fields) => Value::Object(
            fields
                .into_iter()
                .take(32)
                .map(|(key, value)| {
                    let value = if secret_key(&key) {
                        json!("[REDACTED]")
                    } else {
                        let value = if DEVICE_FIELD_KEY.is_match(&key) {
                            match value {
                                Value::String(text) => Value::String(
                                    DEVICE_DIGITS.replace_all(&text, "[REDACTED]").into_owned(),
                                ),
                                Value::Number(_) => json!("[REDACTED]"),
                                value => value,
                            }
                        } else {
                            value
                        };
                        sanitize_value_bounded(value, depth + 1, remaining)
                    };
                    (sanitize_text(&key).chars().take(128).collect(), value)
                })
                .collect(),
        ),
        Value::Array(values) => Value::Array(
            values
                .into_iter()
                .take(32)
                .map(|v| sanitize_value_bounded(v, depth + 1, remaining))
                .collect(),
        ),
        value => value,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_redact_in_nested_fields_and_quoted_error_text() {
        let value = sanitize_value(
            json!({"pairingPin": "123456", "nested": [{"targetPassword": "s e c r e t"}], "error": "pin=123456 password=\"secret words\" token: abc", "count": 42}),
        );
        let text = value.to_string();
        for secret in ["123456", "s e c r e t", "secret words", "abc"] {
            assert!(!text.contains(secret), "{text}");
        }
        assert_eq!(value["count"], 42);
    }

    #[test]
    fn identifiers_redact_in_hotspot_names_and_error_details() {
        let detail = "连接TS-3003E01234567-SETUP失败 softap_ssid=Some(\"Lab 87654321\") \
            names=[TSYD-CPR-13572468, 通盛易达-TS-1003AH24681357] TSYD345678";
        assert_eq!(
            sanitize_text(detail),
            "连接TS-3003E[REDACTED]-SETUP失败 softap_ssid=Some(\"Lab [REDACTED]\") \
            names=[TSYD-CPR-[REDACTED], 通盛易达-TS-1003AH[REDACTED]] [REDACTED]"
        );
    }

    #[test]
    fn identifier_fields_redact_digits_without_discarding_product_models() {
        let value = sanitize_value(json!({
            "product_number": "TS-1003AH01234567",
            "deviceAlias": "demo 76543210",
            "serialSuffix": 345678,
            "nested": {"deviceId": "TS-3003E", "serialNumber": null, "count": 76543210},
        }));
        assert_eq!(
            value,
            json!({
                "product_number": "TS-1003AH[REDACTED]",
                "deviceAlias": "demo [REDACTED]",
                "serialSuffix": "[REDACTED]",
                "nested": {"deviceId": "TS-3003E", "serialNumber": null, "count": 76543210},
            })
        );
    }
}
