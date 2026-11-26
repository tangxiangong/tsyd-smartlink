//! 管理桌面端设备会话、BLE / TCP / 串口通信以及 Wi-Fi 配网。

use smartlink_storage::diagnostics;
pub mod client;
mod desktop;
mod host;
mod wifi;

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeDiagnosticRequest {
    level: String,
    event: String,
    #[serde(default)]
    context: diagnostics::Context,
    #[serde(default)]
    fields: serde_json::Value,
}

fn record_runtime_diagnostic(request: RuntimeDiagnosticRequest) -> Result<(), String> {
    if !matches!(request.level.as_str(), "DEBUG" | "INFO" | "WARN" | "ERROR")
        || request.event.len() > 128
        || !request.event.starts_with("ui.")
        || !request
            .event
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'_')
        || request.fields.to_string().len() > 32768
    {
        return Err("invalid diagnostic event".into());
    }
    diagnostics::record_context(
        &request.level,
        &request.event,
        request.fields,
        request.context,
    );
    Ok(())
}

fn diagnostic_health() -> diagnostics::Health {
    diagnostics::health()
}

fn set_diagnostic_debug(enabled: bool) -> Result<(), String> {
    diagnostics::set_debug(enabled)
}

async fn flush_diagnostics() -> Result<(), String> {
    desktop::host::async_runtime::spawn_blocking(diagnostics::flush)
        .await
        .map_err(|e| e.to_string())?
}

async fn diagnostic_cache_bytes() -> Result<u64, String> {
    desktop::host::async_runtime::spawn_blocking(diagnostics::cache_bytes)
        .await
        .map_err(|error| format!("read diagnostic cache: {error}"))?
}

async fn clear_diagnostic_cache() -> Result<u64, String> {
    desktop::host::async_runtime::spawn_blocking(diagnostics::clear_cache)
        .await
        .map_err(|error| format!("clear diagnostic cache: {error}"))?
}
