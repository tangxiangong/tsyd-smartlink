pub mod cpr_protocol;
mod desktop_ble;
mod desktop_serial;
mod desktop_wifi;
pub mod device_protocol;
mod diagnostic_log;
mod history_date;
mod host_capabilities;
mod host_wifi;
mod network_interfaces;
#[cfg(target_os = "linux")]
mod network_manager;
mod serial_protocol;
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
    path::{Path, PathBuf},
    time::Duration,
};

use rust_xlsxwriter::{Format, Workbook};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ExportFormat {
    Csv,
    Txt,
    Xlsx,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportLogRecord {
    id: String,
    date: String,
    time: String,
    level: String,
    module: String,
    event: String,
    summary: String,
    integrity: String,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    history: Option<ExportHistoryRecord>,
    #[serde(default)]
    device_event: Option<ExportDeviceEvent>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportHistoryRecord {
    date_yyyymmdd: u32,
    record_index: u32,
    timestamp_sec: u32,
}

#[derive(Debug, Deserialize)]
struct ExportDeviceEvent {
    code: u16,
    arg0: u16,
    arg1: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportContext {
    device_alias: String,
    product_number: Option<String>,
    advertised_name: String,
    profile_id: Option<u16>,
    transport: Option<String>,
    address: String,
    firmware: String,
    protocol_version: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportLogsRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
    format: ExportFormat,
    context: ExportContext,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportStartRequest {
    path: String,
    locale: String,
    format: ExportFormat,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportAppendRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
    format: ExportFormat,
    context: ExportContext,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportFinishRequest {
    path: String,
    record_count: usize,
    format: ExportFormat,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportAbortRequest {
    path: String,
    format: ExportFormat,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportTruncateRequest {
    path: String,
    format: ExportFormat,
    committed_bytes: u64,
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeDiagnosticRequest {
    level: String,
    event: String,
    #[serde(default)]
    context: diagnostic_log::Context,
    #[serde(default)]
    fields: serde_json::Value,
}

#[tauri::command]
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
    diagnostic_log::record_context(
        &request.level,
        &request.event,
        request.fields,
        request.context,
    );
    Ok(())
}

#[tauri::command]
fn diagnostic_health() -> diagnostic_log::Health {
    diagnostic_log::health()
}

#[tauri::command]
fn set_diagnostic_debug(enabled: bool) -> Result<(), String> {
    diagnostic_log::set_debug(enabled)
}

#[tauri::command]
async fn flush_diagnostics() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(diagnostic_log::flush)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_diagnostic_folder(app: AppHandle) -> Result<(), String> {
    let directory = app.path().app_log_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        app.opener()
            .open_path(directory.to_string_lossy(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn diagnostic_cache_bytes() -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(diagnostic_log::cache_bytes)
        .await
        .map_err(|error| format!("read diagnostic cache: {error}"))?
}

#[tauri::command]
async fn clear_diagnostic_cache() -> Result<u64, String> {
    tauri::async_runtime::spawn_blocking(diagnostic_log::clear_cache)
        .await
        .map_err(|error| format!("clear diagnostic cache: {error}"))?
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
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<ExportLogsResult, String> {
    crate::diagnostic_log::operation_sync("export_machine_logs", diagnostic_context, false, || {
        let total = request.logs.len();
        emit_export_progress(&app, ExportPhase::Preparing, 0, total, &request.path)?;
        create_export_file(&request.path, &request.locale, request.format)?;
        if let Err(error) = append_export_records(
            &request.path,
            &request.logs,
            &request.locale,
            request.format,
            &request.context,
        )
        .and_then(|()| finish_export_file(&request.path, request.format))
        {
            return match abort_export_file(&request.path, request.format) {
                Ok(()) => Err(error),
                Err(cleanup) => Err(format!("{error}；{cleanup}")),
            };
        }
        emit_export_progress(&app, ExportPhase::Writing, total, total, &request.path)?;

        emit_export_progress(&app, ExportPhase::Finished, total, total, &request.path)?;

        Ok(ExportLogsResult {
            path: request.path,
            record_count: total,
        })
    })
}

#[tauri::command]
fn start_machine_log_export(
    request: ExportStartRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<u64, String> {
    crate::diagnostic_log::operation_sync(
        "start_machine_log_export",
        diagnostic_context,
        false,
        || {
            create_export_file(&request.path, &request.locale, request.format)?;
            export_file_length(&request.path, request.format)
        },
    )
}

#[tauri::command]
fn append_machine_log_export(
    request: ExportAppendRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<u64, String> {
    crate::diagnostic_log::operation_sync(
        "append_machine_log_export",
        diagnostic_context,
        true,
        || {
            append_export_records(
                &request.path,
                &request.logs,
                &request.locale,
                request.format,
                &request.context,
            )?;
            export_file_length(&request.path, request.format)
        },
    )
}

#[tauri::command]
fn finish_machine_log_export(
    request: ExportFinishRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<ExportLogsResult, String> {
    crate::diagnostic_log::operation_sync(
        "finish_machine_log_export",
        diagnostic_context,
        false,
        || {
            finish_export_file(&request.path, request.format)?;
            Ok(ExportLogsResult {
                path: request.path,
                record_count: request.record_count,
            })
        },
    )
}

#[tauri::command]
fn abort_machine_log_export(
    request: ExportAbortRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation_sync(
        "abort_machine_log_export",
        diagnostic_context,
        false,
        || abort_export_file(&request.path, request.format),
    )
}

#[tauri::command]
fn truncate_machine_log_export(
    request: ExportTruncateRequest,
    diagnostic_context: Option<crate::diagnostic_log::Context>,
) -> Result<(), String> {
    crate::diagnostic_log::operation_sync(
        "truncate_machine_log_export",
        diagnostic_context,
        true,
        || truncate_export_file(&request.path, request.format, request.committed_bytes),
    )
}

fn create_export_file(path: &str, locale: &str, format: ExportFormat) -> Result<(), String> {
    if format == ExportFormat::Xlsx {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("无法清理旧 XLSX 文件：{error}")),
        }
    }
    let output_path = export_write_path(path, format);
    let mut file =
        File::create(output_path).map_err(|error| format!("无法创建导出文件：{error}"))?;
    if format == ExportFormat::Txt {
        let mut writer = BufWriter::new(file);
        writer
            .write_all(export_txt_header(locale).as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|error| format!("无法写入导出表头：{error}"))
    } else {
        if format == ExportFormat::Csv {
            file.write_all("\u{feff}".as_bytes())
                .map_err(|error| format!("无法写入 CSV 编码标记：{error}"))?;
        }
        let mut writer = export_csv_writer(file, format);
        writer
            .write_record(export_header_cells(locale))
            .map_err(|error| format!("无法写入导出表头：{error}"))?;
        writer
            .flush()
            .map_err(|error| format!("无法写入导出表头：{error}"))
    }
}

fn append_export_records(
    path: &str,
    logs: &[ExportLogRecord],
    locale: &str,
    format: ExportFormat,
    context: &ExportContext,
) -> Result<(), String> {
    if logs.is_empty() {
        return Ok(());
    }
    let file = OpenOptions::new()
        .append(true)
        .open(export_write_path(path, format))
        .map_err(|error| format!("无法打开导出文件：{error}"))?;
    if format == ExportFormat::Txt {
        let mut writer = BufWriter::new(file);
        for log in logs {
            let line = txt_record_line(log, locale, context)?;
            writer
                .write_all(line.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .map_err(|error| format!("无法写入日志记录：{error}"))?;
        }
        writer
            .flush()
            .map_err(|error| format!("无法完成导出文件写入：{error}"))
    } else {
        let mut writer = export_csv_writer(file, format);
        for log in logs {
            let mut cells = localized_export_cells(log, locale, context)?;
            if format == ExportFormat::Csv {
                cells = cells
                    .into_iter()
                    .map(|value| csv_safe_cell(&value))
                    .collect();
            }
            writer
                .write_record(cells)
                .map_err(|error| format!("无法写入日志记录：{error}"))?;
        }
        writer
            .flush()
            .map_err(|error| format!("无法完成导出文件写入：{error}"))
    }
}

fn export_csv_writer<W: Write>(writer: W, format: ExportFormat) -> csv::Writer<W> {
    let mut builder = csv::WriterBuilder::new();
    builder
        .has_headers(false)
        .quote_style(csv::QuoteStyle::Always);
    if format == ExportFormat::Xlsx {
        builder.delimiter(b'\t');
    }
    builder.from_writer(writer)
}

fn export_txt_header(locale: &str) -> String {
    format!("\u{feff}{}\n", export_header_cells(locale).join("\t"))
}

fn export_write_path(path: &str, format: ExportFormat) -> PathBuf {
    if format == ExportFormat::Xlsx {
        PathBuf::from(format!("{path}.rows.tsv.tmp"))
    } else {
        PathBuf::from(path)
    }
}

fn export_file_length(path: &str, format: ExportFormat) -> Result<u64, String> {
    std::fs::metadata(export_write_path(path, format))
        .map(|metadata| metadata.len())
        .map_err(|error| format!("无法读取导出断点：{error}"))
}

fn truncate_export_file(
    path: &str,
    format: ExportFormat,
    committed_bytes: u64,
) -> Result<(), String> {
    let write_path = export_write_path(path, format);
    let file = OpenOptions::new()
        .write(true)
        .open(&write_path)
        .map_err(|error| format!("无法打开导出断点文件：{error}"))?;
    let current_bytes = file
        .metadata()
        .map_err(|error| format!("无法读取导出断点：{error}"))?
        .len();
    if current_bytes < committed_bytes {
        return Err(format!(
            "导出文件短于已确认断点：当前 {current_bytes} 字节，断点 {committed_bytes} 字节"
        ));
    }
    file.set_len(committed_bytes)
        .map_err(|error| format!("无法恢复导出断点：{error}"))
}

fn finish_export_file(path: &str, format: ExportFormat) -> Result<(), String> {
    if format != ExportFormat::Xlsx {
        return Ok(());
    }
    let rows_path = export_write_path(path, format);
    if !rows_path.exists() && Path::new(path).is_file() {
        return Ok(());
    }
    let package_result = build_xlsx_from_rows(path, &rows_path);
    let cleanup_result = std::fs::remove_file(&rows_path)
        .map_err(|error| format!("无法清理 XLSX 临时文件：{error}"));
    match (package_result, cleanup_result) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(package), Ok(())) => Err(package),
        (Ok(()), Err(cleanup)) => Err(cleanup),
        (Err(package), Err(cleanup)) => Err(format!("{package}；{cleanup}")),
    }
}

fn abort_export_file(path: &str, format: ExportFormat) -> Result<(), String> {
    let mut errors = Vec::new();
    let mut candidates = vec![export_write_path(path, format)];
    if format == ExportFormat::Xlsx {
        candidates.push(PathBuf::from(path));
    }
    for candidate in candidates {
        match std::fs::remove_file(&candidate) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => errors.push(format!("无法清理导出文件 {}：{error}", candidate.display())),
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("；"))
    }
}

fn build_xlsx_from_rows(path: &str, rows_path: &Path) -> Result<(), String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(b'\t')
        .from_path(rows_path)
        .map_err(|error| format!("无法读取 XLSX 临时数据：{error}"))?;
    let mut workbook = Workbook::new();
    let header_format = Format::new().set_bold();
    let worksheet = workbook
        .add_worksheet_with_constant_memory()
        .map_err(|error| format!("无法创建 XLSX 工作表：{error}"))?;
    worksheet
        .set_name("设备日志")
        .and_then(|sheet| sheet.set_freeze_panes(1, 0))
        .map_err(|error| format!("无法设置 XLSX 工作表：{error}"))?;
    for (column, width) in [
        18.0, 20.0, 20.0, 10.0, 12.0, 22.0, 14.0, 14.0, 14.0, 30.0, 12.0, 12.0, 18.0, 12.0, 12.0,
        10.0, 10.0, 16.0, 12.0, 18.0, 12.0, 12.0, 48.0, 12.0,
    ]
    .into_iter()
    .enumerate()
    {
        worksheet
            .set_column_width(column as u16, width)
            .map_err(|error| format!("无法设置 XLSX 列宽：{error}"))?;
    }
    for (row, record) in reader.records().enumerate() {
        let record = record.map_err(|error| format!("无法解析 XLSX 临时数据：{error}"))?;
        for (column, value) in record.iter().enumerate() {
            if row == 0 {
                worksheet
                    .write_string_with_format(row as u32, column as u16, value, &header_format)
                    .map_err(|error| format!("无法写入 XLSX 表头：{error}"))?;
            } else {
                worksheet
                    .write_string(row as u32, column as u16, value)
                    .map_err(|error| format!("无法写入 XLSX 日志：{error}"))?;
            }
        }
    }
    workbook
        .save(path)
        .map_err(|error| format!("无法完成 XLSX 文件：{error}"))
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

fn txt_record_line(
    log: &ExportLogRecord,
    locale: &str,
    context: &ExportContext,
) -> Result<String, String> {
    Ok(localized_export_cells(log, locale, context)?
        .into_iter()
        .map(|value| txt_cell(&value))
        .collect::<Vec<_>>()
        .join("\t"))
}

fn localized_export_cells(
    log: &ExportLogRecord,
    locale: &str,
    context: &ExportContext,
) -> Result<Vec<String>, String> {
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
    let source = match (english, log.source.as_deref()) {
        (true, Some("stored")) => "Device history",
        (true, Some("realtime")) => "Realtime event",
        (false, Some("stored")) => "设备历史",
        (false, Some("realtime")) => "实时事件",
        _ => "",
    };
    let transport = match (english, context.transport.as_deref()) {
        (true, Some("bluetooth")) => "Bluetooth",
        (true, Some("wifi")) => "Wi-Fi",
        (false, Some("bluetooth")) => "蓝牙",
        (false, Some("wifi")) => "Wi-Fi",
        _ => "",
    };
    let history = log.history.as_ref();
    let device_event = log.device_event.as_ref();
    Ok(vec![
        context.device_alias.clone(),
        context.product_number.clone().unwrap_or_default(),
        context.advertised_name.clone(),
        context
            .profile_id
            .map(|value| value.to_string())
            .unwrap_or_default(),
        transport.to_string(),
        context.address.clone(),
        context.firmware.clone(),
        context.protocol_version.clone(),
        source.to_string(),
        log.id.clone(),
        history
            .map(|value| value.date_yyyymmdd.to_string())
            .unwrap_or_default(),
        history
            .map(|value| value.record_index.to_string())
            .unwrap_or_default(),
        history
            .map(|value| value.timestamp_sec.to_string())
            .unwrap_or_default(),
        log.date.clone(),
        log.time.clone(),
        level.to_string(),
        device_event
            .map(|value| (value.code >> 8).to_string())
            .unwrap_or_default(),
        log.module.clone(),
        device_event
            .map(|value| format!("0x{:04X}", value.code))
            .unwrap_or_default(),
        log.event.clone(),
        device_event
            .map(|value| value.arg0.to_string())
            .unwrap_or_default(),
        device_event
            .map(|value| value.arg1.to_string())
            .unwrap_or_default(),
        log.summary.clone(),
        integrity.to_string(),
    ])
}

fn export_header_cells(locale: &str) -> [&'static str; 24] {
    if locale == "en" {
        [
            "Device Alias",
            "Product Number",
            "Advertised Name",
            "Profile ID",
            "Transport",
            "Address",
            "Firmware",
            "Protocol Version",
            "Record Source",
            "Record ID",
            "Device Date",
            "Record Index",
            "Device Timestamp (s)",
            "Date",
            "Time",
            "Level",
            "Module ID",
            "Module",
            "Event Code",
            "Event",
            "Argument 0",
            "Argument 1",
            "Summary",
            "Verification",
        ]
    } else {
        [
            "设备别名",
            "产品编号",
            "广播名称",
            "Profile ID",
            "连接方式",
            "连接地址",
            "固件版本",
            "协议版本",
            "记录来源",
            "记录 ID",
            "设备日期",
            "记录序号",
            "设备时间戳（秒）",
            "日期",
            "时间",
            "级别",
            "模块 ID",
            "模块",
            "事件码",
            "事件",
            "参数 0",
            "参数 1",
            "说明",
            "校验状态",
        ]
    }
}

fn txt_cell(value: &str) -> String {
    value.replace(['\t', '\r', '\n'], " ")
}

fn csv_safe_cell(value: &str) -> String {
    if value
        .chars()
        .next()
        .is_some_and(|character| matches!(character, '=' | '+' | '-' | '@' | '\t' | '\r'))
    {
        format!("'{value}")
    } else {
        value.to_string()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    diagnostic_log::install_panic_hook();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(desktop_ble::DesktopBleState::default())
        .manage(desktop_wifi::DesktopWifiState::default())
        .manage(desktop_serial::DesktopSerialState::default())
        .manage(wifi_onboarding::WifiOnboardingState::default())
        .manage(wifi_provisioning::WifiProvisioningState::default())
        .setup(|app| {
            if let Err(error) = app
                .path()
                .app_log_dir()
                .map_err(|e| e.to_string())
                .and_then(diagnostic_log::initialize)
            {
                eprintln!("Unable to initialize application logs: {error}");
            }
            diagnostic_log::record("INFO", "app.ready", serde_json::json!({}));
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = app_handle.state::<wifi_provisioning::WifiProvisioningState>();
                if let Err(error) = wifi_provisioning::cleanup_stale_profiles_once(&state).await {
                    diagnostic_log::event("ERROR", "app.network_cleanup.failed", &error);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            diagnostic_cache_bytes,
            record_runtime_diagnostic,
            diagnostic_health,
            set_diagnostic_debug,
            flush_diagnostics,
            open_diagnostic_folder,
            clear_diagnostic_cache,
            desktop_serial::serial_ports,
            desktop_serial::serial_connect,
            desktop_serial::serial_disconnect,
            desktop_serial::serial_load_history_page,
            desktop_serial::serial_load_log_storage,
            latest_release_info,
            export_machine_logs,
            start_machine_log_export,
            append_machine_log_export,
            finish_machine_log_export,
            abort_machine_log_export,
            truncate_machine_log_export,
            desktop_ble::ble_scan,
            desktop_ble::ble_trusted_devices,
            desktop_ble::ble_connect,
            desktop_ble::ble_disconnect,
            desktop_ble::ble_forget,
            desktop_ble::ble_wifi_scan,
            desktop_ble::ble_start_stream,
            desktop_ble::ble_stop_stream,
            desktop_ble::ble_get_status,
            desktop_ble::ble_get_battery,
            desktop_ble::ble_get_usage_time,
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
            desktop_wifi::wifi_get_usage_time,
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
        if matches!(event, tauri::RunEvent::Exit) {
            diagnostic_log::shutdown();
        }
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            diagnostic_log::record("INFO", "app.exit.requested", serde_json::json!({}));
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
                        diagnostic_log::event("ERROR", "app.network_restore.failed", &error);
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
    use calamine::{Reader as _, open_workbook_auto};
    use uuid::Uuid;

    fn test_export_context() -> ExportContext {
        ExportContext {
            device_alias: "急救室".to_string(),
            product_number: Some("TS-3003E01234567".to_string()),
            advertised_name: "TS-3003E".to_string(),
            profile_id: Some(1),
            transport: Some("wifi".to_string()),
            address: "192.168.1.25:18080".to_string(),
            firmware: "1.0.0".to_string(),
            protocol_version: "1.0".to_string(),
        }
    }

    fn csv_record_line_for_test(log: &ExportLogRecord, locale: &str) -> Result<String, String> {
        let mut writer = export_csv_writer(Vec::new(), ExportFormat::Csv);
        let cells = localized_export_cells(log, locale, &test_export_context())?
            .into_iter()
            .map(|value| csv_safe_cell(&value));
        writer
            .write_record(cells)
            .map_err(|error| error.to_string())?;
        let bytes = writer.into_inner().map_err(|error| error.to_string())?;
        String::from_utf8(bytes)
            .map(|line| line.trim_end().to_string())
            .map_err(|error| error.to_string())
    }

    fn parse_csv_line(line: &str) -> csv::StringRecord {
        csv::ReaderBuilder::new()
            .has_headers(false)
            .from_reader(line.as_bytes())
            .records()
            .next()
            .unwrap()
            .unwrap()
    }

    #[test]
    fn csv_record_line_includes_date_and_escapes_quotes() {
        let log = ExportLogRecord {
            id: "stored-20260609-8".to_string(),
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "INFO".to_string(),
            module: "按压控制".to_string(),
            event: "周期记录".to_string(),
            summary: "深度 \"38mm\"，运行稳定".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260609,
                record_index: 8,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0104,
                arg0: 38,
                arg1: 100,
            }),
        };

        let record = parse_csv_line(&csv_record_line_for_test(&log, "zh-CN").unwrap());
        assert_eq!(record.len(), 24);
        assert_eq!(&record[0], "急救室");
        assert_eq!(&record[10], "20260609");
        assert_eq!(&record[18], "0x0104");
        assert_eq!(&record[22], "深度 \"38mm\"，运行稳定");
        assert_eq!(&record[23], "已校验");
    }

    #[test]
    fn csv_record_line_uses_english_log_facades() {
        let log = ExportLogRecord {
            id: "stored-20260609-9".to_string(),
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "WARN".to_string(),
            module: "Battery Management".to_string(),
            event: "Low Battery".to_string(),
            summary: "Battery 1 remaining charge: 24%".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260609,
                record_index: 9,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0301,
                arg0: 24,
                arg1: 0,
            }),
        };

        let record = parse_csv_line(&csv_record_line_for_test(&log, "en").unwrap());
        assert_eq!(&record[4], "Wi-Fi");
        assert_eq!(&record[8], "Device history");
        assert_eq!(&record[15], "Warning");
        assert_eq!(&record[17], "Battery Management");
        assert_eq!(&record[18], "0x0301");
        assert_eq!(&record[23], "Verified");
    }

    #[test]
    fn csv_export_rejects_levels_without_a_facade_adapter() {
        let log = ExportLogRecord {
            id: "invalid-level".to_string(),
            date: "2026-06-09".to_string(),
            time: "12:08:31.120".to_string(),
            level: "NFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备已开机".to_string(),
            integrity: "已校验".to_string(),
            source: None,
            history: None,
            device_event: None,
        };

        assert!(csv_record_line_for_test(&log, "zh-CN").is_err());
    }

    #[test]
    fn csv_export_neutralizes_spreadsheet_formulas() {
        let log = ExportLogRecord {
            id: "realtime-1".to_string(),
            date: "2026-08-24".to_string(),
            time: "10:00:00".to_string(),
            level: "WARN".to_string(),
            module: "系统".to_string(),
            event: "测试".to_string(),
            summary: "=HYPERLINK(\"https://invalid.example\")".to_string(),
            integrity: "需复核".to_string(),
            source: Some("realtime".to_string()),
            history: None,
            device_event: Some(ExportDeviceEvent {
                code: 0x0601,
                arg0: 0,
                arg1: 0,
            }),
        };

        let record = parse_csv_line(&csv_record_line_for_test(&log, "zh-CN").unwrap());
        assert_eq!(&record[22], "'=HYPERLINK(\"https://invalid.example\")");
    }

    #[test]
    fn streaming_csv_export_appends_batches_after_one_header() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-stream-export-{}.csv",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let log = ExportLogRecord {
            id: "stored-20260822-1".to_string(),
            date: "2026-08-22".to_string(),
            time: "12:08:31".to_string(),
            level: "INFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备已开机".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260822,
                record_index: 1,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0602,
                arg0: 0,
                arg1: 0,
            }),
        };

        create_export_file(&path_text, "zh-CN", ExportFormat::Csv).unwrap();
        append_export_records(
            &path_text,
            std::slice::from_ref(&log),
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
        )
        .unwrap();
        append_export_records(
            &path_text,
            std::slice::from_ref(&log),
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
        )
        .unwrap();
        let exported = std::fs::read_to_string(&path).unwrap();

        assert_eq!(
            exported
                .matches("\u{feff}\"设备别名\",\"产品编号\"")
                .count(),
            1
        );
        assert_eq!(exported.lines().count(), 3);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn resumable_csv_export_truncates_an_uncommitted_batch() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-resume-export-{}.csv",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let log = ExportLogRecord {
            id: "stored-20260822-atomic".to_string(),
            date: "2026-08-22".to_string(),
            time: "12:08:31".to_string(),
            level: "INFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备已开机".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260822,
                record_index: 1,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0602,
                arg0: 0,
                arg1: 0,
            }),
        };

        create_export_file(&path_text, "zh-CN", ExportFormat::Csv).unwrap();
        let committed_bytes = export_file_length(&path_text, ExportFormat::Csv).unwrap();
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
        )
        .unwrap();
        assert!(export_file_length(&path_text, ExportFormat::Csv).unwrap() > committed_bytes);

        truncate_export_file(&path_text, ExportFormat::Csv, committed_bytes).unwrap();

        assert_eq!(
            export_file_length(&path_text, ExportFormat::Csv).unwrap(),
            committed_bytes
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap().lines().count(), 1);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn txt_export_uses_readable_tab_separated_fields() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-stream-export-{}.txt",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let log = ExportLogRecord {
            id: "stored-20260822-2".to_string(),
            date: "2026-08-22".to_string(),
            time: "12:08:31".to_string(),
            level: "WARN".to_string(),
            module: "电池管理".to_string(),
            event: "低电量".to_string(),
            summary: "电池\t电量低".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260822,
                record_index: 2,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0301,
                arg0: 24,
                arg1: 0,
            }),
        };

        create_export_file(&path_text, "zh-CN", ExportFormat::Txt).unwrap();
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Txt,
            &test_export_context(),
        )
        .unwrap();
        let exported = std::fs::read_to_string(&path).unwrap();

        assert!(exported.starts_with("\u{feff}设备别名\t产品编号\t广播名称"));
        assert!(exported.contains("0x0301\t低电量\t24\t0\t电池 电量低"));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn xlsx_export_builds_a_valid_streamed_worksheet_package() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-stream-export-{}.xlsx",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let log = ExportLogRecord {
            id: "stored-20260822-3".to_string(),
            date: "2026-08-22".to_string(),
            time: "12:08:31".to_string(),
            level: "INFO".to_string(),
            module: "系统".to_string(),
            event: "开机".to_string(),
            summary: "设备 <已开机> & 正常".to_string(),
            integrity: "已校验".to_string(),
            source: Some("stored".to_string()),
            history: Some(ExportHistoryRecord {
                date_yyyymmdd: 20260822,
                record_index: 3,
                timestamp_sec: 43_711,
            }),
            device_event: Some(ExportDeviceEvent {
                code: 0x0602,
                arg0: 0,
                arg1: 0,
            }),
        };

        create_export_file(&path_text, "zh-CN", ExportFormat::Xlsx).unwrap();
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Xlsx,
            &test_export_context(),
        )
        .unwrap();
        finish_export_file(&path_text, ExportFormat::Xlsx).unwrap();
        finish_export_file(&path_text, ExportFormat::Xlsx).unwrap();

        let mut workbook = open_workbook_auto(&path).unwrap();
        let worksheet = workbook.worksheet_range("设备日志").unwrap();
        assert_eq!(worksheet.get_value((0, 0)).unwrap().to_string(), "设备别名");
        assert_eq!(
            worksheet.get_value((1, 22)).unwrap().to_string(),
            "设备 <已开机> & 正常"
        );
        assert_eq!(worksheet.get_value((1, 18)).unwrap().to_string(), "0x0602");
        drop(workbook);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn abort_xlsx_export_removes_temporary_and_output_files() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-abort-export-{}.xlsx",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        create_export_file(&path_text, "zh-CN", ExportFormat::Xlsx).unwrap();
        std::fs::write(&path, b"partial package").unwrap();

        abort_export_file(&path_text, ExportFormat::Xlsx).unwrap();

        assert!(!path.exists());
        assert!(!export_write_path(&path_text, ExportFormat::Xlsx).exists());
    }
}
