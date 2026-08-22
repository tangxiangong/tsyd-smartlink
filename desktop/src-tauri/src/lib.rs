pub mod cpr_protocol;
mod desktop_ble;
mod desktop_wifi;
pub mod device_protocol;
mod diagnostic_log;
mod host_capabilities;
mod host_wifi;
mod network_interfaces;
#[cfg(target_os = "linux")]
mod network_manager;
mod softap_identity;
mod softap_onboarding;
mod softap_transport;
mod trusted_credentials;
pub mod trusted_devices;
mod trusted_wifi_credentials;
mod trusted_wifi_devices;
pub mod wifi_envelope;
mod wifi_onboarding;
mod wifi_provisioning;

use std::{
    fs::{File, OpenOptions},
    io::{BufWriter, Write},
    path::PathBuf,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportLogRecord {
    date: String,
    time: String,
    level: String,
    module: String,
    event: String,
    summary: String,
    integrity: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportLogsRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportStartRequest {
    path: String,
    locale: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportAppendRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportFinishRequest {
    path: String,
    record_count: usize,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ExportProgress {
    phase: ExportPhase,
    written: usize,
    total: usize,
    percent: u8,
    path: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
enum ExportPhase {
    Preparing,
    Writing,
    Finished,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportLogsResult {
    path: String,
    record_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LatestReleaseInfo {
    version: String,
    notes: Option<String>,
    published_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TelemetryDiagnosticEventRequest {
    endpoint: String,
    attempt: u8,
    max_attempts: u8,
    outcome: String,
    raw_error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WifiSampleDiagnosticEventRequest {
    session_id: String,
    stage: String,
    routed: Option<bool>,
    spo2_percent: Option<u8>,
    pulse_rate_bpm: Option<u16>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UiErrorDiagnosticEventRequest {
    context: String,
    raw_error: String,
}

#[tauri::command]
fn record_telemetry_diagnostic_event(
    request: TelemetryDiagnosticEventRequest,
) -> Result<(), String> {
    if request.attempt == 0
        || request.attempt > request.max_attempts
        || !matches!(request.outcome.as_str(), "started" | "succeeded" | "failed")
    {
        return Err("invalid telemetry diagnostic event".to_string());
    }
    diagnostic_log::event(
        if request.outcome == "failed" {
            "ERROR"
        } else {
            "INFO"
        },
        "telemetry.retry",
        &format!(
            "endpoint={} attempt={} max_attempts={} outcome={} raw_error={:?}",
            request.endpoint,
            request.attempt,
            request.max_attempts,
            request.outcome,
            request.raw_error
        ),
    );
    Ok(())
}

#[tauri::command]
fn record_wifi_sample_diagnostic_event(
    request: WifiSampleDiagnosticEventRequest,
) -> Result<(), String> {
    if !request.session_id.starts_with("wifi:")
        || !matches!(request.stage.as_str(), "received" | "stale-cleared")
        || request.spo2_percent.is_some_and(|value| value > 100)
        || request.pulse_rate_bpm.is_some_and(|value| value > 300)
    {
        return Err("invalid WiFi sample diagnostic event".to_string());
    }
    diagnostic_log::event(
        if request.routed == Some(false) {
            "WARN"
        } else {
            "INFO"
        },
        "telemetry.wifi.sample.frontend",
        &format!(
            "session_id={} stage={} routed={:?} spo2_percent={:?} pulse_rate_bpm={:?}",
            request.session_id,
            request.stage,
            request.routed,
            request.spo2_percent,
            request.pulse_rate_bpm
        ),
    );
    Ok(())
}

#[tauri::command]
fn record_ui_error_diagnostic_event(request: UiErrorDiagnosticEventRequest) -> Result<(), String> {
    const CONTEXTS: &[&str] = &[
        "general",
        "bluetoothScan",
        "bluetoothConnect",
        "wifiScan",
        "wifiPresence",
        "wifiNetwork",
        "wifiConnect",
        "batteryRead",
        "logStorage",
        "logHistory",
        "logExport",
        "deviceDisconnect",
        "deviceForget",
        "updateCheck",
        "updateInstall",
    ];
    if !CONTEXTS.contains(&request.context.as_str()) {
        return Err("invalid UI error diagnostic context".to_string());
    }
    let raw_error: String = request
        .raw_error
        .chars()
        .take(2_048)
        .map(|character| {
            if matches!(character, '\r' | '\n' | '\t') {
                ' '
            } else {
                character
            }
        })
        .collect();
    diagnostic_log::event(
        "ERROR",
        "ui.operation.error",
        &format!("context={} raw_error={raw_error:?}", request.context),
    );
    Ok(())
}

pub fn trusted_device_store(
    app: &AppHandle,
) -> Result<trusted_devices::TrustedDeviceStore, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法定位蓝牙绑定记录目录：{error}"))?
        .join("trusted-devices.json");
    Ok(trusted_devices::TrustedDeviceStore::new(path))
}

pub fn trusted_wifi_device_store(
    app: &AppHandle,
) -> Result<trusted_wifi_devices::TrustedWifiDeviceStore, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法定位已配网 WiFi 设备目录：{error}"))?
        .join("trusted-wifi-devices.json");
    Ok(trusted_wifi_devices::TrustedWifiDeviceStore::new(path))
}

#[tauri::command]
async fn latest_release_info(app: AppHandle) -> Result<LatestReleaseInfo, String> {
    let update = app
        .updater_builder()
        .version_comparator(|_, _| true)
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("无法创建更新检查器：{error}"))?
        .check()
        .await
        .map_err(|error| format!("无法读取最新版信息：{error}"))?
        .ok_or_else(|| "更新服务未返回最新版信息".to_string())?;

    Ok(LatestReleaseInfo {
        version: update.version,
        notes: update
            .body
            .map(|notes| notes.trim().to_string())
            .filter(|notes| !notes.is_empty()),
        published_at: update.date.map(|date| date.to_string()),
    })
}

#[tauri::command]
fn export_machine_logs(
    app: AppHandle,
    request: ExportLogsRequest,
) -> Result<ExportLogsResult, String> {
    let total = request.logs.len();
    emit_export_progress(&app, ExportPhase::Preparing, 0, total, &request.path)?;
    create_export_file(&request.path, &request.locale)?;
    append_export_records(&request.path, &request.logs, &request.locale)?;
    emit_export_progress(&app, ExportPhase::Writing, total, total, &request.path)?;

    emit_export_progress(&app, ExportPhase::Finished, total, total, &request.path)?;

    Ok(ExportLogsResult {
        path: request.path,
        record_count: total,
    })
}

#[tauri::command]
fn start_machine_log_export(request: ExportStartRequest) -> Result<(), String> {
    create_export_file(&request.path, &request.locale)
}

#[tauri::command]
fn append_machine_log_export(request: ExportAppendRequest) -> Result<usize, String> {
    append_export_records(&request.path, &request.logs, &request.locale)?;
    Ok(request.logs.len())
}

#[tauri::command]
fn finish_machine_log_export(request: ExportFinishRequest) -> Result<ExportLogsResult, String> {
    Ok(ExportLogsResult {
        path: request.path,
        record_count: request.record_count,
    })
}

fn create_export_file(path: &str, locale: &str) -> Result<(), String> {
    let file =
        File::create(PathBuf::from(path)).map_err(|error| format!("无法创建导出文件：{error}"))?;
    let mut writer = BufWriter::new(file);
    writer
        .write_all(export_header(locale).as_bytes())
        .and_then(|_| writer.flush())
        .map_err(|error| format!("无法写入导出表头：{error}"))
}

fn append_export_records(path: &str, logs: &[ExportLogRecord], locale: &str) -> Result<(), String> {
    if logs.is_empty() {
        return Ok(());
    }
    let file = OpenOptions::new()
        .append(true)
        .open(PathBuf::from(path))
        .map_err(|error| format!("无法打开导出文件：{error}"))?;
    let mut writer = BufWriter::new(file);
    for log in logs {
        let line = csv_record_line(log, locale)?;
        writer
            .write_all(line.as_bytes())
            .and_then(|_| writer.write_all(b"\n"))
            .map_err(|error| format!("无法写入日志记录：{error}"))?;
    }
    writer
        .flush()
        .map_err(|error| format!("无法完成导出文件写入：{error}"))
}

fn export_header(locale: &str) -> &'static str {
    if locale == "en" {
        "\u{feff}Date,Time,Level,Module,Event,Summary,Verification\n"
    } else {
        "\u{feff}日期,时间,级别,模块,事件,说明,校验状态\n"
    }
}

fn emit_export_progress(
    app: &AppHandle,
    phase: ExportPhase,
    written: usize,
    total: usize,
    path: &str,
) -> Result<(), String> {
    let percent = if total == 0 {
        100
    } else {
        ((written as f32 / total as f32) * 100.0).round() as u8
    };

    app.emit(
        "log-export-progress",
        ExportProgress {
            phase,
            written,
            total,
            percent,
            path: path.to_string(),
        },
    )
    .map_err(|error| format!("无法发送导出进度：{error}"))
}

fn csv_cell(value: &str) -> String {
    let escaped = value.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

fn csv_record_line(log: &ExportLogRecord, locale: &str) -> Result<String, String> {
    let english = locale == "en";
    let level = match (english, log.level.as_str()) {
        (true, "INFO") => "Info",
        (true, "WARN") => "Warning",
        (true, "ERROR") => "Fault",
        (true, "DEBUG") => "Debug",
        (false, "INFO") => "信息",
        (false, "WARN") => "警告",
        (false, "ERROR") => "故障",
        (false, "DEBUG") => "调试",
        _ => return Err("日志级别缺少可读适配，已取消导出".into()),
    };
    let integrity = match (english, log.integrity.as_str()) {
        (true, "已校验") => "Verified",
        (true, "未校验") => "Unverified",
        (true, "需复核") => "Review Required",
        _ => log.integrity.as_str(),
    };
    Ok([
        log.date.as_str(),
        log.time.as_str(),
        level,
        log.module.as_str(),
        log.event.as_str(),
        log.summary.as_str(),
        integrity,
    ]
    .map(csv_cell)
    .join(","))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(desktop_ble::DesktopBleState::default())
        .manage(desktop_wifi::DesktopWifiState::default())
        .manage(wifi_onboarding::WifiOnboardingState::default())
        .manage(wifi_provisioning::WifiProvisioningState::default())
        .setup(|app| {
            let log_dir = app
                .path()
                .app_log_dir()
                .map_err(|error| format!("resolve app_log_dir: {error}"))?;
            diagnostic_log::initialize(log_dir)?;
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = app_handle.state::<wifi_provisioning::WifiProvisioningState>();
                if let Err(error) = wifi_provisioning::cleanup_stale_profiles_once(&state).await {
                    eprintln!("Unable to clean stale SoftAP profiles: {error}");
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            latest_release_info,
            export_machine_logs,
            start_machine_log_export,
            append_machine_log_export,
            finish_machine_log_export,
            record_telemetry_diagnostic_event,
            record_wifi_sample_diagnostic_event,
            record_ui_error_diagnostic_event,
            desktop_ble::ble_scan,
            desktop_ble::ble_trusted_devices,
            desktop_ble::ble_connect,
            desktop_ble::ble_disconnect,
            desktop_ble::ble_forget,
            desktop_ble::ble_wifi_scan,
            desktop_ble::ble_wifi_provision,
            desktop_ble::ble_wifi_provision_current,
            desktop_ble::ble_start_stream,
            desktop_ble::ble_stop_stream,
            desktop_ble::ble_get_status,
            desktop_ble::ble_get_battery,
            desktop_ble::ble_load_history,
            desktop_ble::ble_load_history_page,
            desktop_ble::ble_load_log_storage,
            desktop_wifi::wifi_connect,
            desktop_wifi::wifi_scan_lan,
            desktop_wifi::wifi_trusted_presence,
            desktop_wifi::wifi_disconnect,
            desktop_wifi::wifi_start_stream,
            desktop_wifi::wifi_stop_stream,
            desktop_wifi::wifi_get_status,
            desktop_wifi::wifi_get_battery,
            desktop_wifi::wifi_load_history,
            desktop_wifi::wifi_load_history_page,
            desktop_wifi::wifi_load_log_storage,
            desktop_wifi::wifi_connect_trusted,
            trusted_wifi_devices::wifi_trusted_devices,
            trusted_wifi_devices::wifi_trust_device,
            trusted_wifi_devices::wifi_forget_trusted_device,
            host_wifi::current_wifi_network,
            host_capabilities::host_link_capabilities,
            wifi_onboarding::wifi_onboarding_capabilities,
            softap_onboarding::wifi_onboarding_softap_scan,
            wifi_onboarding::wifi_onboarding_start,
            wifi_onboarding::wifi_onboarding_finalize,
            wifi_onboarding::wifi_onboarding_restore_network,
            wifi_onboarding::wifi_onboarding_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<wifi_provisioning::WifiProvisioningState>();
            if state.begin_exit_cleanup() {
                api.prevent_exit();
                let app_handle = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    let restore_result = {
                        let state = app_handle.state::<wifi_provisioning::WifiProvisioningState>();
                        wifi_provisioning::restore_on_exit(&state).await
                    };
                    if let Err(error) = restore_result {
                        eprintln!("Unable to restore WiFi before exit: {error}");
                    }
                    app_handle.exit(0);
                });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn csv_record_line_includes_date_and_escapes_quotes() {
        let log = ExportLogRecord {
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "INFO".to_string(),
            module: "按压控制".to_string(),
            event: "周期记录".to_string(),
            summary: "深度 \"38mm\"，运行稳定".to_string(),
            integrity: "已校验".to_string(),
        };

        assert_eq!(
            csv_record_line(&log, "zh-CN").unwrap(),
            "\"2026-06-09\",\"12:08:31.120\",\"信息\",\"按压控制\",\"周期记录\",\"深度 \"\"38mm\"\"，运行稳定\",\"已校验\""
        );
    }

    #[test]
    fn csv_record_line_uses_english_log_facades() {
        let log = ExportLogRecord {
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "WARN".to_string(),
            module: "Battery Management".to_string(),
            event: "Low Battery".to_string(),
            summary: "Battery 1 remaining charge: 24%".to_string(),
            integrity: "已校验".to_string(),
        };

        assert_eq!(
            csv_record_line(&log, "en").unwrap(),
            "\"2026-06-09\",\"12:08:31.120\",\"Warning\",\"Battery Management\",\"Low Battery\",\"Battery 1 remaining charge: 24%\",\"Verified\""
        );
    }

    #[test]
    fn csv_export_rejects_levels_without_a_facade_adapter() {
        let log = ExportLogRecord {
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "NFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备已开机".to_string(),
            integrity: "已校验".to_string(),
        };

        assert!(csv_record_line(&log, "zh-CN").is_err());
    }

    #[test]
    fn streaming_csv_export_appends_batches_after_one_header() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-stream-export-{}.csv",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let log = ExportLogRecord {
            date: "2026-08-22".to_string(),
            time: "12:08:31".to_string(),
            level: "INFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备已开机".to_string(),
            integrity: "已校验".to_string(),
        };

        create_export_file(&path_text, "zh-CN").unwrap();
        append_export_records(&path_text, std::slice::from_ref(&log), "zh-CN").unwrap();
        append_export_records(&path_text, std::slice::from_ref(&log), "zh-CN").unwrap();
        let exported = std::fs::read_to_string(&path).unwrap();

        assert_eq!(exported.matches("\u{feff}日期,时间").count(), 1);
        assert_eq!(exported.lines().count(), 3);
        std::fs::remove_file(path).unwrap();
    }
}
