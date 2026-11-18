//! 过滤诊断日志中的凭据、原始数据及控制字符。

use std::sync::LazyLock;

use serde_json::{Value, json};

// 入队前清洗系统错误和结构化字段，限制日志大小并遮蔽凭据。
static SECRET_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
    r#"(?i)((?:pairing[_-]?pin|pin|password|passwd|pwd|psk|secret|token|authorization|密码|配对码)["']?\s*[:=]\s*)(?:Some\()?\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;)}]+)"#
).expect("constant diagnostic redaction expression")
});
pub(super) fn sanitize_text(text: &str) -> String {
    let redacted = SECRET_TEXT.replace_all(text, "${1}[REDACTED]");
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
}
