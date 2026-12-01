//! 查询设备历史日志、处理游标和筛选条件，并读取日志存储用量。

use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};

use smartlink_protocol::{
    common::{
        CPR_PROFILE_ID, FrameType, INJECTION_PROFILE_ID, LogDayPayload, LogModuleUsagePayload,
        LogStoragePayload, StoredLogPayload, supports_history_event, supports_history_module,
    },
    devices::injection::{InjectionLogDetail, InjectionLogDetailDto},
};

use super::DesktopBleSession;
use super::transport::{LOG_QUERY_RETRIES, LOG_QUERY_TIMEOUT, RESPONSE_RETRIES};

const HISTORY_LOG_LIMIT_MAX: usize = 200;
const HISTORY_SCAN_BATCH_MAX: u32 = 50;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalLogDto {
    date_yyyymmdd: u32,
    record_index: u32,
    timestamp_sec: u32,
    level: &'static str,
    module: String,
    event_name: String,
    code: u16,
    arg0: u16,
    arg1: u16,
    summary: String,
    /// Profile 3 record detail page values.
    injection: Option<InjectionLogDetailDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogStorageDto {
    online: bool,
    mounted: bool,
    had_write_error: bool,
    capacity_bytes: u32,
    total_records: u32,
    record_slot_size: u16,
    total_days: u16,
    /// 按日志模块分类的条数，下标 `i` 对应 `module_id = i + 1`。
    module_records: Vec<u32>,
}

fn log_storage_dto(storage: LogStoragePayload, usage: LogModuleUsagePayload) -> LogStorageDto {
    LogStorageDto {
        online: storage.online,
        mounted: storage.mounted,
        had_write_error: storage.had_write_error,
        capacity_bytes: storage.capacity_bytes,
        total_records: storage.total_records,
        record_slot_size: storage.record_slot_size,
        total_days: storage.total_days,
        module_records: usage.module_records,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleHistoryRequest {
    pub peripheral_id: String,
    pub limit: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursorDto {
    day_index: u16,
    record_offset: u32,
    date_yyyymmdd: Option<u32>,
    snapshot_record_count: Option<u32>,
    before_date_yyyymmdd: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFiltersDto {
    start_date: String,
    end_date: String,
    level: String,
    module_id: Option<u8>,
    event_code: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BleHistoryPageRequest {
    pub(super) peripheral_id: String,
    pub(super) request_id: u64,
    cursor: Option<HistoryCursorDto>,
    page_size: usize,
    scan_size: u32,
    #[serde(default)]
    count_only: bool,
    #[serde(default)]
    skip_records: u32,
    /// 浏览首页时逐条通知界面；统计和导出只消费最终结果。
    #[serde(default)]
    report_records: bool,
    #[serde(default)]
    filters: HistoryFiltersDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPageDto {
    records: Vec<HistoricalLogDto>,
    next_cursor: Option<HistoryCursorDto>,
    scanned_records: u32,
    counted_records: Option<u32>,
}

fn validate_history_filters(profile_id: u16, filters: &HistoryFiltersDto) -> Result<(), String> {
    if !matches!(
        filters.level.as_str(),
        "" | "all" | "INFO" | "WARN" | "ERROR" | "DEBUG"
    ) {
        return Err("日志级别筛选值无效".to_string());
    }
    if filters
        .module_id
        .is_some_and(|module| !supports_history_module(profile_id, module))
    {
        return Err("日志模块筛选值无效".to_string());
    }
    if filters
        .event_code
        .is_some_and(|code| !supports_history_event(profile_id, code))
    {
        return Err("日志事件筛选值无效".to_string());
    }
    if let (Some(module), Some(code)) = (filters.module_id, filters.event_code)
        && module != (code >> 8) as u8
    {
        return Err("日志模块与事件筛选不一致".to_string());
    }
    if !valid_history_date(&filters.start_date) || !valid_history_date(&filters.end_date) {
        return Err("日志日期筛选值无效".to_string());
    }
    if !filters.start_date.is_empty()
        && !filters.end_date.is_empty()
        && filters.start_date > filters.end_date
    {
        return Err("日志开始日期不能晚于结束日期".to_string());
    }
    Ok(())
}

fn valid_history_date(value: &str) -> bool {
    smartlink_protocol::common::history::valid(value)
}

impl DesktopBleSession {
    pub(super) fn begin_history_request(&self, request_id: u64) {
        self.history_request_id
            .fetch_max(request_id, Ordering::AcqRel);
    }

    fn history_request_is_current(&self, request_id: u64) -> bool {
        self.history_request_id.load(Ordering::Acquire) == request_id
    }

    pub(super) async fn load_history(&self, limit: usize) -> Result<Vec<HistoricalLogDto>, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let limit = limit.min(HISTORY_LOG_LIMIT_MAX);
        let mut logs = Vec::with_capacity(limit);
        let mut day_index = 0u16;
        let mut total_days = u16::MAX;

        while logs.len() < limit && day_index < total_days {
            let response = self
                .send_frame_with_payload_timeout_and_wait(
                    FrameType::LogDayRequest,
                    &day_index.to_le_bytes(),
                    &[FrameType::LogDay],
                    RESPONSE_RETRIES,
                    LOG_QUERY_TIMEOUT,
                )
                .await?;
            let day = LogDayPayload::decode(response.payload())
                .map_err(|error| format!("无法解码日志日期响应：{error:?}"))?;
            total_days = day.total_days;
            if !day.valid {
                break;
            }

            for offset in 0..day.record_count {
                let record_index =
                    smartlink_protocol::common::stored_log_index(day.record_count, offset);
                if logs.len() >= limit {
                    break;
                }
                let mut request = [0u8; 8];
                request[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                request[4..].copy_from_slice(&record_index.to_le_bytes());
                let record = self.request_stored_log(profile_id, &request).await?;
                logs.push(historical_log(
                    profile_id,
                    day.date_yyyymmdd,
                    record_index,
                    record,
                ));
            }
            day_index = day_index.saturating_add(1);
        }

        Ok(logs)
    }

    pub(super) async fn load_history_page(
        &self,
        request: BleHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let (profile_id, progress) = {
            let inner = self.inner.lock().await;
            (
                inner.profile_id,
                inner.app.clone().filter(|_| request.report_records),
            )
        };
        validate_history_filters(profile_id, &request.filters)?;
        if !self.history_request_is_current(request.request_id) {
            return Err("日志查询已被新的请求取消".to_string());
        }
        if (request.count_only || request.skip_records > 0)
            && (!smartlink_protocol::common::history::has_date_buckets(profile_id)
                || !matches!(request.filters.level.as_str(), "" | "all")
                || request.filters.module_id.is_some()
                || request.filters.event_code.is_some()
                || (request.count_only && request.cursor.is_some()))
        {
            return Err("目录定位仅支持日期筛选，目录计数必须从头开始".to_string());
        }
        let mut skip_records = request.skip_records;
        let mut counted_records = request.count_only.then_some(0u32);
        let page_size = request.page_size.clamp(1, 50);
        let scan_size = request.scan_size.clamp(1, HISTORY_SCAN_BATCH_MAX);
        let mut cursor = request.cursor.unwrap_or_default();
        let mut records = Vec::with_capacity(page_size);
        let mut total_days = u16::MAX;
        let mut scanned_records = 0u32;

        'days: while cursor.day_index < total_days {
            if !self.history_request_is_current(request.request_id) {
                return Err("日志查询已被新的请求取消".to_string());
            }
            let mut day = self.request_history_day(cursor.day_index).await?;
            if !self.history_request_is_current(request.request_id) {
                return Err("日志查询已被新的请求取消".to_string());
            }
            total_days = day.total_days;
            if cursor.date_yyyymmdd.is_none()
                && let Some(before_date) = cursor.before_date_yyyymmdd
                && (!day.valid || day.date_yyyymmdd >= before_date)
            {
                let mut found = None;
                for day_index in 0..total_days {
                    if !self.history_request_is_current(request.request_id) {
                        return Err("日志查询已被新的请求取消".to_string());
                    }
                    let candidate = self.request_history_day(day_index).await?;
                    if candidate.valid && candidate.date_yyyymmdd < before_date {
                        found = Some((day_index, candidate));
                        break;
                    }
                }
                let Some((day_index, candidate)) = found else {
                    break 'days;
                };
                cursor.day_index = day_index;
                day = candidate;
                total_days = day.total_days;
            }
            if let Some(expected_date) = cursor.date_yyyymmdd
                && (!day.valid || day.date_yyyymmdd != expected_date)
            {
                let mut found = None;
                for day_index in 0..total_days {
                    if !self.history_request_is_current(request.request_id) {
                        return Err("日志查询已被新的请求取消".to_string());
                    }
                    let candidate = self.request_history_day(day_index).await?;
                    if candidate.valid && candidate.date_yyyymmdd == expected_date {
                        found = Some((day_index, candidate));
                        break;
                    }
                }
                let Some((day_index, candidate)) = found else {
                    return Err("日志分页位置已被设备保留策略移除，请重新查询".to_string());
                };
                cursor.day_index = day_index;
                day = candidate;
                total_days = day.total_days;
            }
            if !day.valid {
                break;
            }
            // 日目录已包含日期，先按范围筛选，减少设备端逐条读取。
            if smartlink_protocol::common::history::has_date_buckets(profile_id)
                && smartlink_protocol::common::history::past_start(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                )
            {
                break;
            }
            if smartlink_protocol::common::history::has_date_buckets(profile_id)
                && !smartlink_protocol::common::history::matches(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                    &request.filters.end_date,
                )
            {
                cursor.day_index = cursor.day_index.saturating_add(1);
                cursor.record_offset = 0;
                cursor.date_yyyymmdd = None;
                cursor.snapshot_record_count = None;
                cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                continue;
            }
            if cursor.date_yyyymmdd.is_none() {
                cursor.date_yyyymmdd = Some(day.date_yyyymmdd);
                cursor.snapshot_record_count = Some(day.record_count);
            }
            let snapshot_record_count = cursor.snapshot_record_count.unwrap_or(day.record_count);
            if day.record_count < snapshot_record_count
                || cursor.record_offset > snapshot_record_count
            {
                return Err("日志日期内容已变化，请重新查询".to_string());
            }
            if let Some(count) = counted_records.as_mut() {
                *count = count
                    .checked_add(snapshot_record_count)
                    .ok_or_else(|| "日志总数超出支持范围".to_string())?;
                cursor.record_offset = snapshot_record_count;
            }
            let skipped = skip_records.min(snapshot_record_count - cursor.record_offset);
            skip_records -= skipped;
            cursor.record_offset += skipped;
            while cursor.record_offset < snapshot_record_count {
                if !self.history_request_is_current(request.request_id) {
                    return Err("日志查询已被新的请求取消".to_string());
                }
                let record_index = smartlink_protocol::common::stored_log_index(
                    snapshot_record_count,
                    cursor.record_offset,
                );
                let mut payload = [0u8; 8];
                payload[..4].copy_from_slice(&day.date_yyyymmdd.to_le_bytes());
                payload[4..].copy_from_slice(&record_index.to_le_bytes());
                let stored = self.request_stored_log(profile_id, &payload).await?;
                if !self.history_request_is_current(request.request_id) {
                    return Err("日志查询已被新的请求取消".to_string());
                }
                cursor.record_offset += 1;
                scanned_records = scanned_records.saturating_add(1);
                let record = historical_log(profile_id, day.date_yyyymmdd, record_index, stored);
                if history_matches(&record, &request.filters) {
                    if let Some(app) = &progress {
                        let _ = app.emit(
                            "ble-history-record",
                            serde_json::json!({
                                "peripheralId": &request.peripheral_id,
                                "requestId": request.request_id,
                                "record": &record,
                            }),
                        );
                    }
                    records.push(record);
                    if records.len() == page_size {
                        if cursor.record_offset >= snapshot_record_count {
                            cursor.day_index = cursor.day_index.saturating_add(1);
                            cursor.record_offset = 0;
                            cursor.date_yyyymmdd = None;
                            cursor.snapshot_record_count = None;
                            cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                        }
                        let has_more = cursor.day_index < total_days;
                        return Ok(HistoryPageDto {
                            records,
                            next_cursor: has_more.then_some(cursor),
                            scanned_records,
                            counted_records,
                        });
                    }
                }
                if scanned_records >= scan_size {
                    if cursor.record_offset >= snapshot_record_count {
                        cursor.day_index = cursor.day_index.saturating_add(1);
                        cursor.record_offset = 0;
                        cursor.date_yyyymmdd = None;
                        cursor.snapshot_record_count = None;
                        cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
                    }
                    return Ok(HistoryPageDto {
                        records,
                        next_cursor: (cursor.day_index < total_days).then_some(cursor),
                        scanned_records,
                        counted_records,
                    });
                }
            }
            cursor.day_index = cursor.day_index.saturating_add(1);
            cursor.record_offset = 0;
            cursor.date_yyyymmdd = None;
            cursor.snapshot_record_count = None;
            cursor.before_date_yyyymmdd = Some(day.date_yyyymmdd);
        }
        Ok(HistoryPageDto {
            records,
            next_cursor: None,
            scanned_records,
            counted_records,
        })
    }

    /// 微量注射泵日志分为 STORED_LOG 和 STORED_LOG_DETAIL，列表与导出均需读取两部分。
    async fn request_stored_log(
        &self,
        profile_id: u16,
        request: &[u8; 8],
    ) -> Result<StoredLogPayload, String> {
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::StoredLogRequest,
                request,
                &[FrameType::StoredLog],
                RESPONSE_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let mut record = StoredLogPayload::decode_for_profile(profile_id, response.payload())
            .map_err(|error| format!("无法解码历史日志响应：{error:?}"))?;
        if profile_id == INJECTION_PROFILE_ID {
            let detail = self
                .send_frame_with_payload_timeout_and_wait(
                    FrameType::StoredLogDetailRequest,
                    request,
                    &[FrameType::StoredLogDetail],
                    RESPONSE_RETRIES,
                    LOG_QUERY_TIMEOUT,
                )
                .await?;
            record.injection = Some(
                InjectionLogDetail::decode(response.payload(), detail.payload())
                    .map_err(|error| format!("无法解码历史日志详情响应：{error:?}"))?,
            );
        }
        Ok(record)
    }

    async fn request_history_day(&self, day_index: u16) -> Result<LogDayPayload, String> {
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogDayRequest,
                &day_index.to_le_bytes(),
                &[FrameType::LogDay],
                RESPONSE_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        LogDayPayload::decode(response.payload())
            .map_err(|error| format!("无法解码日志日期响应：{error:?}"))
    }

    pub(super) async fn load_log_storage(&self) -> Result<LogStorageDto, String> {
        let _lifecycle = self.lifecycle.lock().await;
        let profile_id = self.inner.lock().await.profile_id;
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogStorageRequest,
                &[],
                &[FrameType::LogStorage],
                LOG_QUERY_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let storage = LogStoragePayload::decode(response.payload())
            .map_err(|error| format!("无法解码日志存储响应：{error:?}"))?;
        if profile_id == INJECTION_PROFILE_ID {
            return Ok(log_storage_dto(
                storage,
                LogModuleUsagePayload {
                    module_records: Vec::new(),
                },
            ));
        }
        let response = self
            .send_frame_with_payload_timeout_and_wait(
                FrameType::LogModuleUsageRequest,
                &[],
                &[FrameType::LogModuleUsage],
                LOG_QUERY_RETRIES,
                LOG_QUERY_TIMEOUT,
            )
            .await?;
        let usage = LogModuleUsagePayload::decode_for_profile(profile_id, response.payload())
            .map_err(|error| format!("无法解码日志模块占用响应：{error:?}"))?;
        Ok(log_storage_dto(storage, usage))
    }
}

fn historical_log(
    profile_id: u16,
    date_yyyymmdd: u32,
    record_index: u32,
    log: StoredLogPayload,
) -> HistoricalLogDto {
    let summary = log.summary_for_profile(profile_id);
    HistoricalLogDto {
        date_yyyymmdd: log.date_yyyymmdd.unwrap_or(date_yyyymmdd),
        record_index,
        timestamp_sec: log.timestamp_sec,
        level: log.level.as_str(),
        module: log.module_label_for_profile(profile_id).to_string(),
        event_name: if profile_id == CPR_PROFILE_ID {
            summary
                .split_whitespace()
                .next()
                .unwrap_or("记录损坏")
                .to_string()
        } else {
            log.event_label_for_profile(profile_id).to_string()
        },
        code: log.code,
        arg0: log.arg0,
        arg1: log.arg1,
        summary,
        injection: log.injection.map(Into::into),
    }
}

fn history_matches(record: &HistoricalLogDto, filters: &HistoryFiltersDto) -> bool {
    smartlink_protocol::common::history::matches(
        record.date_yyyymmdd,
        &filters.start_date,
        &filters.end_date,
    ) && (filters.level.is_empty() || filters.level == "all" || record.level == filters.level)
        && filters
            .module_id
            .is_none_or(|module| (record.code >> 8) as u8 == module)
        && filters.event_code.is_none_or(|code| record.code == code)
}

#[cfg(test)]
mod tests {
    //! 验证日志筛选的固件协议边界和过期请求失效规则。

    use super::*;
    use smartlink_protocol::common::INFUSION_PROFILE_ID;

    #[test]
    fn history_filters_apply_to_the_full_device_record_shape() {
        let record = HistoricalLogDto {
            date_yyyymmdd: 20260822,
            record_index: 7,
            timestamp_sec: 1_787_354_000,
            level: "ERROR",
            module: "系统".to_string(),
            event_name: "看门狗复位".to_string(),
            code: 0x0604,
            arg0: 1,
            arg1: 2,
            summary: "系统发生看门狗复位".to_string(),
            injection: None,
        };
        let filters = HistoryFiltersDto {
            start_date: "2026-08-01".to_string(),
            end_date: "2026-08-31".to_string(),
            level: "ERROR".to_string(),
            module_id: Some(6),
            event_code: Some(0x0604),
        };

        assert!(history_matches(&record, &filters));
        assert!(!history_matches(
            &record,
            &HistoryFiltersDto {
                module_id: Some(5),
                ..filters
            }
        ));
    }

    #[test]
    fn history_filters_reject_values_outside_the_firmware_catalog() {
        assert!(validate_history_filters(CPR_PROFILE_ID, &HistoryFiltersDto::default()).is_ok());
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(8),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(5),
                    event_code: Some(0x0602),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    event_code: Some(0xFFFF),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    start_date: "2026-09-01".to_string(),
                    end_date: "2026-08-01".to_string(),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
        assert!(!valid_history_date("2023-12-31"));
        assert!(!valid_history_date("2026-13-01"));
        assert!(valid_history_date("2026-08-22"));
    }

    #[test]
    fn profile_two_history_filters_accept_only_infusion_catalog_over_ble() {
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(1),
                    event_code: Some(0x010A),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_ok()
        );
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(2),
                    event_code: Some(0x0214),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_ok()
        );
        assert!(
            validate_history_filters(
                CPR_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(2),
                    event_code: Some(0x0213),
                    ..HistoryFiltersDto::default()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn newer_history_request_cancels_older_generations() {
        let session = DesktopBleSession::default();

        session.begin_history_request(8);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(7);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(9);
        assert!(!session.history_request_is_current(8));
        assert!(session.history_request_is_current(9));
    }
}
