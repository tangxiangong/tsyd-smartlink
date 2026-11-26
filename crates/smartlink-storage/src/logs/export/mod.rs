//! 日志导出请求、进度与会话操作。

mod files;

use serde::{Deserialize, Serialize};

use crate::diagnostics;

use self::files::{
    abort_export_file, append_export_records, create_export_file, finish_export_file,
    truncate_export_file,
};

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ExportFormat {
    Csv,
    Txt,
    Xlsx,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportLogRecord {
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
pub struct ExportHistoryRecord {
    date_yyyymmdd: u32,
    record_index: u32,
    timestamp_sec: u32,
}

#[derive(Debug, Deserialize)]
pub struct ExportDeviceEvent {
    code: u16,
    arg0: u16,
    arg1: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportContext {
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
pub struct ExportLogsRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
    format: ExportFormat,
    context: ExportContext,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStartRequest {
    path: String,
    locale: String,
    format: ExportFormat,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFileOwnership {
    stream: String,
    workbook: Option<String>,
    workbook_token: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStartResult {
    committed_bytes: u64,
    file_ownership: ExportFileOwnership,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAppendRequest {
    path: String,
    logs: Vec<ExportLogRecord>,
    locale: String,
    format: ExportFormat,
    context: ExportContext,
    file_ownership: ExportFileOwnership,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFinishRequest {
    path: String,
    record_count: usize,
    format: ExportFormat,
    file_ownership: ExportFileOwnership,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAbortRequest {
    path: String,
    format: ExportFormat,
    file_ownership: Option<ExportFileOwnership>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportTruncateRequest {
    path: String,
    format: ExportFormat,
    committed_bytes: u64,
    file_ownership: ExportFileOwnership,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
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
pub struct ExportLogsResult {
    path: String,
    record_count: usize,
}

pub fn export_machine_logs(
    mut on_progress: impl FnMut(ExportProgress) -> Result<(), String>,
    request: ExportLogsRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<ExportLogsResult, String> {
    diagnostics::operation_sync("export_machine_logs", diagnostic_context, false, || {
        let total = request.logs.len();
        emit_export_progress(
            &mut on_progress,
            ExportPhase::Preparing,
            0,
            total,
            &request.path,
        )?;
        let opened = create_export_file(&request.path, &request.locale, request.format)?;
        if let Err(error) = append_export_records(
            &request.path,
            &request.logs,
            &request.locale,
            request.format,
            &request.context,
            &opened.file_ownership,
        )
        .and_then(|_| finish_export_file(&request.path, request.format, &opened.file_ownership))
        {
            return match abort_export_file(&request.path, request.format, &opened.file_ownership) {
                Ok(()) => Err(error),
                Err(cleanup) => Err(format!("{error}；{cleanup}")),
            };
        }
        emit_export_progress(
            &mut on_progress,
            ExportPhase::Writing,
            total,
            total,
            &request.path,
        )?;

        emit_export_progress(
            &mut on_progress,
            ExportPhase::Finished,
            total,
            total,
            &request.path,
        )?;

        Ok(ExportLogsResult {
            path: request.path,
            record_count: total,
        })
    })
}

pub fn start_machine_log_export(
    request: ExportStartRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<ExportStartResult, String> {
    diagnostics::operation_sync(
        "start_machine_log_export",
        diagnostic_context,
        false,
        || create_export_file(&request.path, &request.locale, request.format),
    )
}

pub fn append_machine_log_export(
    request: ExportAppendRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<u64, String> {
    diagnostics::operation_sync(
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
                &request.file_ownership,
            )
        },
    )
}

pub fn finish_machine_log_export(
    request: ExportFinishRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<ExportLogsResult, String> {
    diagnostics::operation_sync(
        "finish_machine_log_export",
        diagnostic_context,
        false,
        || {
            finish_export_file(&request.path, request.format, &request.file_ownership)?;
            Ok(ExportLogsResult {
                path: request.path,
                record_count: request.record_count,
            })
        },
    )
}

pub fn abort_machine_log_export(
    request: ExportAbortRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation_sync(
        "abort_machine_log_export",
        diagnostic_context,
        false,
        || {
            if let Some(ownership) = request.file_ownership.as_ref() {
                abort_export_file(&request.path, request.format, ownership)?;
            }
            Ok(())
        },
    )
}

pub fn truncate_machine_log_export(
    request: ExportTruncateRequest,
    diagnostic_context: Option<diagnostics::Context>,
) -> Result<(), String> {
    diagnostics::operation_sync(
        "truncate_machine_log_export",
        diagnostic_context,
        true,
        || {
            truncate_export_file(
                &request.path,
                request.format,
                request.committed_bytes,
                &request.file_ownership,
            )
        },
    )
}

fn emit_export_progress(
    on_progress: &mut impl FnMut(ExportProgress) -> Result<(), String>,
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

    on_progress(ExportProgress {
        phase,
        written,
        total,
        percent,
        path: path.to_string(),
    })
}

#[cfg(test)]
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

#[cfg(test)]
mod tests {
    use calamine::{Reader as _, open_workbook_auto};
    use uuid::Uuid;

    use super::files::export_write_path;
    use super::*;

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

        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Csv).unwrap();
        append_export_records(
            &path_text,
            std::slice::from_ref(&log),
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
            &started.file_ownership,
        )
        .unwrap();
        append_export_records(
            &path_text,
            std::slice::from_ref(&log),
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
            &started.file_ownership,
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

        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Csv).unwrap();
        let committed_bytes = started.committed_bytes;
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Csv,
            &test_export_context(),
            &started.file_ownership,
        )
        .unwrap();
        assert!(path.metadata().unwrap().len() > committed_bytes);

        truncate_export_file(
            &path_text,
            ExportFormat::Csv,
            committed_bytes,
            &started.file_ownership,
        )
        .unwrap();

        assert_eq!(path.metadata().unwrap().len(), committed_bytes);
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

        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Txt).unwrap();
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Txt,
            &test_export_context(),
            &started.file_ownership,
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

        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Xlsx).unwrap();
        append_export_records(
            &path_text,
            &[log],
            "zh-CN",
            ExportFormat::Xlsx,
            &test_export_context(),
            &started.file_ownership,
        )
        .unwrap();
        finish_export_file(&path_text, ExportFormat::Xlsx, &started.file_ownership).unwrap();
        finish_export_file(&path_text, ExportFormat::Xlsx, &started.file_ownership).unwrap();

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
    fn abort_xlsx_export_preserves_existing_workbook() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-abort-export-{}.xlsx",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        std::fs::write(&path, b"existing workbook").unwrap();
        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Xlsx).unwrap();

        abort_export_file(&path_text, ExportFormat::Xlsx, &started.file_ownership).unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), b"existing workbook");
        assert!(!export_write_path(&path_text, ExportFormat::Xlsx).exists());
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn failed_xlsx_packaging_preserves_existing_workbook_and_rows() {
        let path = std::env::temp_dir().join(format!(
            "tsyd-smartlink-retry-export-{}.xlsx",
            Uuid::new_v4()
        ));
        let path_text = path.to_string_lossy();
        let rows_path = export_write_path(&path_text, ExportFormat::Xlsx);
        std::fs::write(&path, b"existing workbook").unwrap();
        let started = create_export_file(&path_text, "zh-CN", ExportFormat::Xlsx).unwrap();
        let invalid_rows = b"header\tsecond column\nmissing column\n";
        std::fs::write(&rows_path, invalid_rows).unwrap();

        assert!(
            finish_export_file(&path_text, ExportFormat::Xlsx, &started.file_ownership).is_err()
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"existing workbook");
        assert_eq!(std::fs::read(&rows_path).unwrap(), invalid_rows);

        std::fs::write(&rows_path, b"header\tsecond column\ndata\tmore data\n").unwrap();
        finish_export_file(&path_text, ExportFormat::Xlsx, &started.file_ownership).unwrap();
        assert!(!rows_path.exists());
        assert!(std::fs::read(&path).unwrap().starts_with(b"PK\x03\x04"));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn xlsx_export_does_not_overwrite_an_existing_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logs.xlsx");
        let path = path.to_str().unwrap();
        let rows = export_write_path(path, ExportFormat::Xlsx);
        std::fs::write(&rows, b"original rows").unwrap();
        let error = start_machine_log_export(
            ExportStartRequest {
                path: path.to_owned(),
                locale: "zh-CN".into(),
                format: ExportFormat::Xlsx,
            },
            None,
        )
        .unwrap_err();
        assert_eq!(error, "Log export destination already exists");
        assert_eq!(std::fs::read(rows).unwrap(), b"original rows");
    }
}
