//! 根据设备日期目录、游标和请求代次读取历史日志，提供串口与 Wi-Fi 共用的数据模型。

use serde::{Deserialize, Serialize};

use smartlink_protocol::cpr::{
    CPR_PROFILE_ID, FrameType, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID, InjectionLogDetail,
    InjectionLogDetailDto, LogDayPayload, LogModuleUsagePayload, LogStoragePayload,
    SUPPORTED_LOG_EVENT_CODES, StoredLogPayload,
};

use super::session::DesktopWifiSession;

/// 日志查询要走 Task_Log 委托并访问日志存储，固件自己按 `WDG_LOG_QUERY_GRACE_MS`
/// （3 s）放宽看门狗，因此这类请求不能用通用超时，否则设备还在正常应答就被判失败。
pub(super) const LOG_QUERY_TIMEOUT_MS: u64 = 4_000;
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
    /// 注射泵的日志详情页数据。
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

pub(crate) fn log_storage_dto(
    storage: LogStoragePayload,
    usage: LogModuleUsagePayload,
) -> LogStorageDto {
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiHistoryRequest {
    pub(super) endpoint: String,
    pub(super) limit: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCursorDto {
    pub(crate) day_index: u16,
    pub(crate) record_offset: u32,
    pub(crate) date_yyyymmdd: Option<u32>,
    pub(crate) snapshot_record_count: Option<u32>,
    pub(crate) before_date_yyyymmdd: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFiltersDto {
    pub(crate) start_date: String,
    pub(crate) end_date: String,
    pub(crate) level: String,
    pub(crate) module_id: Option<u8>,
    pub(crate) event_code: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiHistoryPageRequest {
    pub(crate) endpoint: String,
    pub(crate) request_id: u64,
    pub(crate) cursor: Option<HistoryCursorDto>,
    pub(crate) page_size: usize,
    pub(crate) scan_size: u32,
    #[serde(default)]
    pub(crate) count_only: bool,
    #[serde(default)]
    pub(crate) skip_records: u32,
    #[serde(default)]
    pub(crate) filters: HistoryFiltersDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPageDto {
    pub(crate) records: Vec<HistoricalLogDto>,
    pub(crate) next_cursor: Option<HistoryCursorDto>,
    pub(crate) scanned_records: u32,
    pub(crate) counted_records: Option<u32>,
}

pub(crate) fn validate_history_filters(
    profile_id: u16,
    filters: &HistoryFiltersDto,
) -> Result<(), String> {
    if !matches!(
        filters.level.as_str(),
        "" | "all" | "INFO" | "WARN" | "ERROR" | "DEBUG"
    ) {
        return Err("日志级别筛选值无效".to_string());
    }
    let valid_module = |module: u8| {
        if profile_id == smartlink_protocol::cpr::INJECTION_PROFILE_ID {
            (1..=4).contains(&module)
        } else if profile_id == INFUSION_PROFILE_ID {
            (1..=2).contains(&module)
        } else {
            (1..=7).contains(&module)
        }
    };
    if filters
        .module_id
        .is_some_and(|module| !valid_module(module))
    {
        return Err("日志模块筛选值无效".to_string());
    }
    let valid_event = |code: u16| {
        if profile_id == smartlink_protocol::cpr::INJECTION_PROFILE_ID {
            (1..=4).contains(&(code >> 8)) && (1..=16).contains(&(code & 255))
        } else if profile_id == INFUSION_PROFILE_ID {
            matches!(code, 0x0101..=0x0102 | 0x0105..=0x0107 | 0x0109..=0x010A | 0x0201..=0x0214)
        } else {
            SUPPORTED_LOG_EVENT_CODES.contains(&code)
        }
    };
    if filters.event_code.is_some_and(|code| !valid_event(code)) {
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
    smartlink_protocol::history::valid(value)
}

impl DesktopWifiSession {
    pub(super) async fn load_history(&self, limit: usize) -> Result<Vec<HistoricalLogDto>, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.profile_id().await;
        let limit = limit.min(HISTORY_LOG_LIMIT_MAX);
        let mut logs = Vec::with_capacity(limit);
        let mut day_index = 0u16;
        let mut total_days = u16::MAX;

        while logs.len() < limit && day_index < total_days {
            let response = self
                .request_with_timeout(
                    FrameType::LogDayRequest,
                    &day_index.to_le_bytes(),
                    &[FrameType::LogDay],
                    LOG_QUERY_TIMEOUT_MS,
                )
                .await?;
            let day = LogDayPayload::decode(response.payload())
                .map_err(|_| "设备日志日期响应格式不正确".to_string())?;
            total_days = day.total_days;
            if !day.valid {
                break;
            }

            for offset in 0..day.record_count {
                let record_index =
                    smartlink_protocol::cpr::stored_log_index(day.record_count, offset);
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
        request: WifiHistoryPageRequest,
    ) -> Result<HistoryPageDto, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.profile_id().await;
        validate_history_filters(profile_id, &request.filters)?;
        if !self.history_request_is_current(request.request_id) {
            return Err("日志查询已被新的请求取消".to_string());
        }
        if (request.count_only || request.skip_records > 0)
            && (!smartlink_protocol::history::has_date_buckets(profile_id)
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
            // 日期目录足以排除范围外的记录，直接跳到下一天。
            if smartlink_protocol::history::has_date_buckets(profile_id)
                && smartlink_protocol::history::past_start(
                    day.date_yyyymmdd,
                    &request.filters.start_date,
                )
            {
                break;
            }
            if smartlink_protocol::history::has_date_buckets(profile_id)
                && !smartlink_protocol::history::matches(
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
                let record_index = smartlink_protocol::cpr::stored_log_index(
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
                    records.push(record);
                    if records.len() == page_size {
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

    /// 注射泵记录分两帧传输，列表和导出都在读齐记录及详情后构造。
    async fn request_stored_log(
        &self,
        profile_id: u16,
        request: &[u8; 8],
    ) -> Result<StoredLogPayload, String> {
        let response = self
            .request_with_timeout(
                FrameType::StoredLogRequest,
                request,
                &[FrameType::StoredLog],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let mut record = StoredLogPayload::decode_for_profile(profile_id, response.payload())
            .map_err(|_| "设备历史日志响应格式不正确".to_string())?;
        if profile_id == INJECTION_PROFILE_ID {
            let detail = self
                .request_with_timeout(
                    FrameType::StoredLogDetailRequest,
                    request,
                    &[FrameType::StoredLogDetail],
                    LOG_QUERY_TIMEOUT_MS,
                )
                .await?;
            record.injection = Some(
                InjectionLogDetail::decode(response.payload(), detail.payload())
                    .map_err(|_| "设备历史日志详情响应格式不正确".to_string())?,
            );
        }
        Ok(record)
    }

    async fn request_history_day(&self, day_index: u16) -> Result<LogDayPayload, String> {
        let response = self
            .request_with_timeout(
                FrameType::LogDayRequest,
                &day_index.to_le_bytes(),
                &[FrameType::LogDay],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        LogDayPayload::decode(response.payload())
            .map_err(|_| "设备日志日期响应格式不正确".to_string())
    }

    pub(super) async fn load_log_storage(&self) -> Result<LogStorageDto, String> {
        let _operation = self.operation.lock().await;
        let profile_id = self.profile_id().await;
        let response = self
            .request_with_timeout(
                FrameType::LogStorageRequest,
                &[],
                &[FrameType::LogStorage],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let storage = LogStoragePayload::decode(response.payload())
            .map_err(|_| "设备日志存储响应格式不正确".to_string())?;
        if profile_id == smartlink_protocol::cpr::INJECTION_PROFILE_ID {
            return Ok(log_storage_dto(
                storage,
                LogModuleUsagePayload {
                    module_records: Vec::new(),
                },
            ));
        }
        let response = self
            .request_with_timeout(
                FrameType::LogModuleUsageRequest,
                &[],
                &[FrameType::LogModuleUsage],
                LOG_QUERY_TIMEOUT_MS,
            )
            .await?;
        let usage = LogModuleUsagePayload::decode_for_profile(profile_id, response.payload())
            .map_err(|_| "设备日志模块占用响应格式不正确".to_string())?;
        Ok(log_storage_dto(storage, usage))
    }
}

pub(crate) fn historical_log(
    profile_id: u16,
    date_yyyymmdd: u32,
    record_index: u32,
    log: StoredLogPayload,
) -> HistoricalLogDto {
    HistoricalLogDto {
        date_yyyymmdd: log.date_yyyymmdd.unwrap_or(date_yyyymmdd),
        record_index,
        timestamp_sec: log.timestamp_sec,
        level: log.level.as_str(),
        module: log.module_label_for_profile(profile_id).to_string(),
        event_name: if profile_id == CPR_PROFILE_ID {
            log.summary()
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
        summary: log.summary_for_profile(profile_id),
        injection: log.injection.map(Into::into),
    }
}

pub(crate) fn history_matches(record: &HistoricalLogDto, filters: &HistoryFiltersDto) -> bool {
    smartlink_protocol::history::matches(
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
    //! 验证较新的日志请求可替代旧请求，以及不同协议类型的筛选边界。

    use super::*;

    #[test]
    fn newer_history_request_cancels_older_generations() {
        let session = DesktopWifiSession::default();

        session.begin_history_request(8);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(7);
        assert!(session.history_request_is_current(8));
        session.begin_history_request(9);
        assert!(!session.history_request_is_current(8));
        assert!(session.history_request_is_current(9));
    }

    #[test]
    fn profile_two_history_filters_accept_only_infusion_catalog_over_wifi() {
        assert!(
            validate_history_filters(
                INFUSION_PROFILE_ID,
                &HistoryFiltersDto {
                    module_id: Some(1),
                    event_code: Some(0x0109),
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
}
