//! 日志文件编码、分批写入、断点恢复及 XLSX 封装。

use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use rust_xlsxwriter::{DocProperties, Format, Workbook};
use tempfile::{NamedTempFile, TempPath};
use uuid::Uuid;

use super::{ExportContext, ExportFileOwnership, ExportFormat, ExportLogRecord, ExportStartResult};

const OWNERSHIP_CHANGED: &str = "Log export file ownership changed";
const WORKBOOK_EXPORT_PROPERTY: &str = "SmartLinkExportId";

pub(super) fn create_export_file(
    path: &str,
    locale: &str,
    format: ExportFormat,
) -> Result<ExportStartResult, String> {
    let output_path = export_write_path(path, format);
    let workbook = if format == ExportFormat::Xlsx {
        workbook_snapshot(Path::new(path))?
    } else {
        None
    };
    let mut staged = NamedTempFile::new_in(export_parent(&output_path))
        .map_err(|error| format!("无法创建导出文件：{error}"))?;
    write_export_header(staged.as_file_mut(), locale, format)?;
    let committed_bytes = file_metadata(staged.as_file())?.len();
    let file = if format == ExportFormat::Xlsx {
        staged.persist_noclobber(&output_path)
    } else {
        // A fresh export always gets a new file identity, even when replace was selected.
        staged.persist(&output_path)
    }
    .map_err(|error| match error.error.kind() {
        io::ErrorKind::AlreadyExists => "Log export destination already exists".into(),
        _ => format!("无法创建导出文件：{}", error.error),
    })?;
    Ok(ExportStartResult {
        committed_bytes,
        file_ownership: ExportFileOwnership {
            stream: file_identity(&file)?,
            workbook,
            workbook_token: (format == ExportFormat::Xlsx).then(|| Uuid::new_v4().to_string()),
        },
    })
}

fn export_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn write_export_header(file: &mut File, locale: &str, format: ExportFormat) -> Result<(), String> {
    if format == ExportFormat::Txt {
        let mut writer = BufWriter::new(file);
        writer
            .write_all(export_txt_header(locale).as_bytes())
            .and_then(|_| writer.flush())
            .and_then(|_| writer.get_ref().sync_data())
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
            .and_then(|_| writer.get_ref().sync_data())
            .map_err(|error| format!("无法写入导出表头：{error}"))
    }
}

pub(super) fn append_export_records(
    path: &str,
    logs: &[ExportLogRecord],
    locale: &str,
    format: ExportFormat,
    context: &ExportContext,
    ownership: &ExportFileOwnership,
) -> Result<u64, String> {
    let mut file = open_owned_export_file(
        &export_write_path(path, format),
        &ownership.stream,
        OpenOptions::new().read(true).append(true),
    )?;
    if format == ExportFormat::Txt {
        let mut writer = BufWriter::new(&mut file);
        for log in logs {
            let line = txt_record_line(log, locale, context)?;
            writer
                .write_all(line.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .map_err(|error| format!("无法写入日志记录：{error}"))?;
        }
        // 断点会在命令返回后持久化，先确认这一批文件数据已落盘。
        writer
            .flush()
            .and_then(|_| writer.get_ref().sync_data())
            .map_err(|error| format!("无法完成导出文件写入：{error}"))?;
    } else {
        let mut writer = export_csv_writer(&mut file, format);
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
            .and_then(|_| writer.get_ref().sync_data())
            .map_err(|error| format!("无法完成导出文件写入：{error}"))?;
    }
    Ok(file_metadata(&file)?.len())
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

pub(super) fn export_write_path(path: &str, format: ExportFormat) -> PathBuf {
    // 写入分批记录时暂存 TSV，完成后流式封装 XLSX。
    if format == ExportFormat::Xlsx {
        PathBuf::from(format!("{path}.rows.tsv.tmp"))
    } else {
        PathBuf::from(path)
    }
}

fn file_metadata(file: &File) -> Result<Metadata, String> {
    let metadata = file
        .metadata()
        .map_err(|error| format!("无法读取导出文件：{error}"))?;
    if !metadata.is_file() {
        return Err(OWNERSHIP_CHANGED.into());
    }
    Ok(metadata)
}

fn timestamp(time: io::Result<SystemTime>) -> Option<u128> {
    time.ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|age| age.as_nanos())
}

#[cfg(unix)]
fn file_identity(file: &File) -> Result<String, String> {
    use std::os::unix::fs::MetadataExt;

    let metadata = file_metadata(file)?;
    Ok(format!(
        "unix:{}:{}:{:?}",
        metadata.dev(),
        metadata.ino(),
        timestamp(metadata.created())
    ))
}

#[cfg(windows)]
fn file_identity(file: &File) -> Result<String, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };

    let metadata = file_metadata(file)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the handle belongs to the open File and the output struct is writable.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(format!(
            "无法读取导出文件标识：{}",
            io::Error::last_os_error()
        ));
    }
    Ok(format!(
        "windows:{}:{}:{}:{:?}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        timestamp(metadata.created())
    ))
}

fn open_owned_export_file(
    path: &Path,
    expected: &str,
    options: &OpenOptions,
) -> Result<File, String> {
    let entry = fs::symlink_metadata(path).map_err(export_open_error)?;
    if !entry.file_type().is_file() {
        return Err(OWNERSHIP_CHANGED.into());
    }
    let file = options.open(path).map_err(export_open_error)?;
    if file_identity(&file)? != expected {
        return Err(OWNERSHIP_CHANGED.into());
    }
    Ok(file)
}

fn export_open_error(error: io::Error) -> String {
    if error.kind() == io::ErrorKind::NotFound {
        OWNERSHIP_CHANGED.into()
    } else {
        format!("无法打开导出文件：{error}")
    }
}

fn workbook_snapshot(path: &Path) -> Result<Option<String>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(export_open_error(error)),
    };
    if !metadata.file_type().is_file() {
        return Err(OWNERSHIP_CHANGED.into());
    }
    let file = File::open(path).map_err(export_open_error)?;
    let metadata = file_metadata(&file)?;
    Ok(Some(format!(
        "{}:{}:{:?}",
        file_identity(&file)?,
        metadata.len(),
        timestamp(metadata.modified())
    )))
}

fn published_workbook_matches(path: &Path, token: &str) -> bool {
    let Ok(token) = Uuid::parse_str(token) else {
        return false;
    };
    let Ok(file) = File::open(path) else {
        return false;
    };
    let Ok(mut archive) = zip::ZipArchive::new(file) else {
        return false;
    };
    let Ok(properties) = archive.by_name("docProps/custom.xml") else {
        return false;
    };
    let mut xml = String::new();
    let marker =
        format!(r#"name="{WORKBOOK_EXPORT_PROPERTY}"><vt:lpwstr>{token}</vt:lpwstr></property>"#);
    properties.take(16 * 1024).read_to_string(&mut xml).is_ok() && xml.contains(&marker)
}

pub(super) fn truncate_export_file(
    path: &str,
    format: ExportFormat,
    committed_bytes: u64,
    ownership: &ExportFileOwnership,
) -> Result<(), String> {
    let write_path = export_write_path(path, format);
    let file = open_owned_export_file(
        &write_path,
        &ownership.stream,
        OpenOptions::new().read(true).write(true),
    )?;
    let current_bytes = file_metadata(&file)?.len();
    if current_bytes < committed_bytes {
        return Err(format!(
            "导出文件短于已确认断点：当前 {current_bytes} 字节，断点 {committed_bytes} 字节"
        ));
    }
    file.set_len(committed_bytes)
        .and_then(|_| file.sync_data())
        .map_err(|error| format!("无法恢复导出断点：{error}"))
}

pub(super) fn finish_export_file(
    path: &str,
    format: ExportFormat,
    ownership: &ExportFileOwnership,
) -> Result<(), String> {
    let rows_path = export_write_path(path, format);
    if format != ExportFormat::Xlsx {
        open_owned_export_file(&rows_path, &ownership.stream, OpenOptions::new().read(true))?;
        return Ok(());
    }
    let output_path = Path::new(path);
    let workbook_token = ownership
        .workbook_token
        .as_deref()
        .ok_or(OWNERSHIP_CHANGED)?;
    let current_workbook = workbook_snapshot(output_path)?;
    if current_workbook != ownership.workbook {
        // A retry can acknowledge only a workbook that contains this checkpoint's export token.
        if current_workbook.is_some() && published_workbook_matches(output_path, workbook_token) {
            return remove_owned_export_file(&rows_path, &ownership.stream);
        }
        return Err(OWNERSHIP_CHANGED.into());
    }
    let rows =
        open_owned_export_file(&rows_path, &ownership.stream, OpenOptions::new().read(true))?;
    // 同目录先封装再替换目标。封装失败时保留已有工作簿和可重试的 TSV。
    let mut package = tempfile::Builder::new()
        .prefix(".smartlink-log-")
        .suffix(".xlsx.tmp")
        .tempfile_in(export_parent(&rows_path))
        .map_err(|error| format!("无法创建 XLSX 临时文件：{error}"))?;
    build_xlsx_from_rows(rows, package.as_file_mut(), workbook_token)?;
    package
        .as_file()
        .sync_all()
        .map_err(|error| format!("无法保存 XLSX 文件：{error}"))?;
    publish_workbook(package, output_path, ownership.workbook.as_deref())?;
    remove_owned_export_file(&rows_path, &ownership.stream)
}

fn publish_workbook(
    package: NamedTempFile,
    path: &Path,
    previous: Option<&str>,
) -> Result<(), String> {
    let backup = if let Some(expected) = previous {
        if workbook_snapshot(path)?.as_deref() != Some(expected) {
            return Err(OWNERSHIP_CHANGED.into());
        }
        let backup = quarantine_file(path)?.ok_or(OWNERSHIP_CHANGED)?;
        match workbook_snapshot(&backup.file) {
            Ok(Some(ref observed)) if observed == expected => Some(backup),
            result => {
                backup.restore(path)?;
                result?;
                return Err(OWNERSHIP_CHANGED.into());
            }
        }
    } else {
        None
    };

    // Exclusive publish protects files created at the destination during finalization.
    match package.persist_noclobber(path) {
        Ok(_) => {
            if let Some(backup) = backup {
                backup.remove()?;
            }
            Ok(())
        }
        Err(error) => {
            if let Some(backup) = backup {
                backup.restore(path)?;
            }
            Err(match error.error.kind() {
                io::ErrorKind::AlreadyExists => OWNERSHIP_CHANGED.into(),
                _ => format!("无法保存 XLSX 文件：{}", error.error),
            })
        }
    }
}

pub(super) fn abort_export_file(
    path: &str,
    format: ExportFormat,
    ownership: &ExportFileOwnership,
) -> Result<(), String> {
    remove_owned_export_file(&export_write_path(path, format), &ownership.stream)
}

fn remove_owned_export_file(path: &Path, expected: &str) -> Result<(), String> {
    let _file = match open_owned_export_file(path, expected, OpenOptions::new().read(true)) {
        Ok(file) => file,
        Err(error) if error == OWNERSHIP_CHANGED => return Ok(()),
        Err(error) => return Err(error),
    };
    let Some(backup) = quarantine_file(path)? else {
        return Ok(());
    };
    // A pathname can change after validation. Verify the entry that was actually moved.
    match open_owned_export_file(&backup.file, expected, OpenOptions::new().read(true)) {
        Ok(file) => {
            drop(file);
            backup.remove()
        }
        Err(error) => {
            backup.restore(path)?;
            if error == OWNERSHIP_CHANGED {
                Ok(())
            } else {
                Err(error)
            }
        }
    }
}

struct QuarantinedFile {
    directory: PathBuf,
    file: PathBuf,
}

fn quarantine_file(path: &Path) -> Result<Option<QuarantinedFile>, String> {
    let file_name = path.file_name().ok_or(OWNERSHIP_CHANGED)?;
    // Keep the holding directory on disk if interrupted. A moved file may be unrelated.
    let directory = tempfile::Builder::new()
        .prefix(".smartlink-export-hold-")
        .tempdir_in(export_parent(path))
        .map_err(|error| format!("无法暂存导出文件：{error}"))?
        .keep();
    let held = directory.join(file_name);
    match fs::rename(path, &held) {
        Ok(()) => Ok(Some(QuarantinedFile {
            directory,
            file: held,
        })),
        Err(error) => {
            let _ = fs::remove_dir(directory);
            if error.kind() == io::ErrorKind::NotFound {
                Ok(None)
            } else {
                Err(format!("无法暂存导出文件：{error}"))
            }
        }
    }
}

impl QuarantinedFile {
    fn preserved_error(&self) -> String {
        format!("Log export file preserved at {}", self.file.display())
    }

    fn restore(self, original: &Path) -> Result<(), String> {
        let mut held = TempPath::try_from_path(&self.file).map_err(|_| self.preserved_error())?;
        held.disable_cleanup(true);
        held.persist_noclobber(original)
            .map_err(|_| self.preserved_error())?;
        let _ = fs::remove_dir(self.directory);
        Ok(())
    }

    fn remove(self) -> Result<(), String> {
        fs::remove_file(&self.file).map_err(|_| self.preserved_error())?;
        let _ = fs::remove_dir(self.directory);
        Ok(())
    }
}

fn build_xlsx_from_rows(
    rows: File,
    package: &mut File,
    workbook_token: &str,
) -> Result<(), String> {
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .delimiter(b'\t')
        .from_reader(rows);
    let mut workbook = Workbook::new();
    workbook.set_properties(
        &DocProperties::new().set_custom_property(WORKBOOK_EXPORT_PROPERTY, workbook_token),
    );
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
        .save_to_writer(package)
        .map_err(|error| format!("无法完成 XLSX 文件：{error}"))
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
    // 对公式起始字符加文本前缀，避免表格应用求值。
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

#[cfg(test)]
mod tests {
    use super::super::{ExportDeviceEvent, ExportHistoryRecord, test_export_context};
    use super::*;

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
}
