import { INJECTION_LOG_CODES } from "../protocol/injection-log";
import {
  SUPPORTED_CPR_LOG_CODES,
  INFUSION_PROFILE_ID,
  INJECTION_PROFILE_ID,
  type LogDayPayload,
} from "../protocol/cpr-protocol";
import { SUPPORTED_INFUSION_STORED_LOG_CODES } from "../protocol/infusion-protocol";
import type {
  HistoricalLogRecord,
  HistoryCursor,
  HistoryFilters,
  HistoryPage,
} from "./types";

export interface HistoryPageRequest {
  requestId: number;
  cursor: HistoryCursor | null;
  filters: HistoryFilters;
  profileId?: number;
  pageSize?: number;
  scanSize?: number;
}

export interface HistoryPageSource {
  isCurrent: () => boolean;
  requestDay: (dayIndex: number) => Promise<LogDayPayload>;
  requestRecord: (dateYyyymmdd: number, recordIndex: number) => Promise<HistoricalLogRecord>;
}

let nextHistoryRequestId = 1;

export function allocateHistoryRequestId(): number {
  const requestId = nextHistoryRequestId;
  nextHistoryRequestId += 1;
  return requestId;
}

export async function loadDeviceHistoryPage(
  request: HistoryPageRequest,
  source: HistoryPageSource,
): Promise<HistoryPage> {
  validateHistoryFilters(request.filters, request.profileId ?? 1);
  ensureCurrent(source);
  const pageSize = clamp(request.pageSize ?? 10, 1, 50);
  const scanSize = clamp(request.scanSize ?? pageSize, 1, 50);
  const cursor: HistoryCursor = { dayIndex: 0, recordOffset: 0, ...(request.cursor ?? {}) };
  const records: HistoricalLogRecord[] = [];
  let totalDays = 0xffff;
  let scannedRecords = 0;

  while (cursor.dayIndex < totalDays) {
    ensureCurrent(source);
    let day = await source.requestDay(cursor.dayIndex);
    ensureCurrent(source);
    totalDays = day.totalDays;

    if (
      cursor.dateYyyymmdd == null &&
      cursor.beforeDateYyyymmdd != null &&
      (!day.valid || day.dateYyyymmdd >= cursor.beforeDateYyyymmdd)
    ) {
      const found = await findDay(
        totalDays,
        source,
        (candidate) => candidate.valid && candidate.dateYyyymmdd < cursor.beforeDateYyyymmdd!,
      );
      if (!found) break;
      cursor.dayIndex = found.dayIndex;
      day = found.day;
      totalDays = day.totalDays;
    }

    if (
      cursor.dateYyyymmdd != null &&
      (!day.valid || day.dateYyyymmdd !== cursor.dateYyyymmdd)
    ) {
      const expectedDate = cursor.dateYyyymmdd;
      const found = await findDay(
        totalDays,
        source,
        (candidate) => candidate.valid && candidate.dateYyyymmdd === expectedDate,
      );
      if (!found) throw new Error("日志分页位置已被设备保留策略移除，请重新查询");
      cursor.dayIndex = found.dayIndex;
      day = found.day;
      totalDays = day.totalDays;
    }

    if (!day.valid) break;
    if (cursor.dateYyyymmdd == null) {
      cursor.dateYyyymmdd = day.dateYyyymmdd;
      cursor.snapshotRecordCount = day.recordCount;
    }
    const snapshotRecordCount = cursor.snapshotRecordCount ?? day.recordCount;
    if (day.recordCount < snapshotRecordCount) {
      throw new Error("日志日期内容已变化，请重新查询");
    }

    while (cursor.recordOffset < snapshotRecordCount) {
      ensureCurrent(source);
      const recordIndex = request.profileId === INJECTION_PROFILE_ID
        ? cursor.recordOffset : snapshotRecordCount - 1 - cursor.recordOffset;
      const record = await source.requestRecord(day.dateYyyymmdd, recordIndex);
      ensureCurrent(source);
      cursor.recordOffset += 1;
      scannedRecords += 1;
      if (historyRecordMatchesFilters(record, request.filters)) records.push(record);

      if (records.length >= pageSize || scannedRecords >= scanSize) {
        advanceFinishedDay(cursor, snapshotRecordCount, day.dateYyyymmdd);
        return {
          records,
          nextCursor: cursor.dayIndex < totalDays ? { ...cursor } : null,
          scannedRecords,
        };
      }
    }
    advanceDay(cursor, day.dateYyyymmdd);
  }

  return { records, nextCursor: null, scannedRecords };
}

export function historyRecordMatchesFilters(
  record: HistoricalLogRecord,
  filters: HistoryFilters,
): boolean {
  const date = yyyymmddToIso(record.dateYyyymmdd);
  const time = secondsToTime(record.timestampSec);
  const levelLabel = ({ INFO: "信息", WARN: "警告", ERROR: "故障", DEBUG: "调试" } as const)[record.level];
  const query = filters.query.trim().toLowerCase();
  return (
    (!filters.startDate || date >= filters.startDate) &&
    (!filters.endDate || date <= filters.endDate) &&
    (filters.level === "all" || record.level === filters.level) &&
    (filters.moduleId === undefined || (record.code >> 8) === filters.moduleId) &&
    (filters.eventCode === undefined || record.code === filters.eventCode) &&
    (!query || [
      date,
      time,
      record.level,
      levelLabel,
      record.module,
      record.eventName,
      record.summary,
      "已校验",
    ]
      .join(" ")
      .toLowerCase()
      .includes(query))
  );
}

function validateHistoryFilters(filters: HistoryFilters, profileId: number): void {
  if (filters.startDate && !validIsoDate(filters.startDate)) throw new Error("日志开始日期无效");
  if (filters.endDate && !validIsoDate(filters.endDate)) throw new Error("日志结束日期无效");
  if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
    throw new Error("日志开始日期不能晚于结束日期");
  }
  const maxModule = profileId === 3 ? 4 : profileId === INFUSION_PROFILE_ID ? 2 : 7;
  if (filters.moduleId !== undefined && (filters.moduleId < 1 || filters.moduleId > maxModule)) {
    throw new Error("日志模块筛选无效");
  }
  const supportedCodes: readonly number[] = profileId === 3 ? INJECTION_LOG_CODES : profileId === INFUSION_PROFILE_ID
    ? SUPPORTED_INFUSION_STORED_LOG_CODES
    : SUPPORTED_CPR_LOG_CODES;
  if (
    filters.eventCode !== undefined &&
    !supportedCodes.includes(filters.eventCode)
  ) {
    throw new Error("日志事件筛选无效");
  }
}

async function findDay(
  totalDays: number,
  source: HistoryPageSource,
  matches: (day: LogDayPayload) => boolean,
): Promise<{ dayIndex: number; day: LogDayPayload } | null> {
  for (let dayIndex = 0; dayIndex < totalDays; dayIndex += 1) {
    ensureCurrent(source);
    const day = await source.requestDay(dayIndex);
    if (matches(day)) return { dayIndex, day };
  }
  return null;
}

function advanceFinishedDay(
  cursor: HistoryCursor,
  snapshotRecordCount: number,
  dateYyyymmdd: number,
): void {
  if (cursor.recordOffset >= snapshotRecordCount) advanceDay(cursor, dateYyyymmdd);
}

function advanceDay(cursor: HistoryCursor, dateYyyymmdd: number): void {
  cursor.dayIndex += 1;
  cursor.recordOffset = 0;
  cursor.dateYyyymmdd = null;
  cursor.snapshotRecordCount = null;
  cursor.beforeDateYyyymmdd = dateYyyymmdd;
}

function ensureCurrent(source: HistoryPageSource): void {
  if (!source.isCurrent()) throw new Error("日志查询已被新的请求取消");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function validIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function yyyymmddToIso(value: number): string {
  if (value === 0) return "--";
  const text = String(value).padStart(8, "0");
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function secondsToTime(value: number): string {
  if (value === 0xffffffff) return "--";
  const hours = Math.floor(value / 3_600) % 24;
  const minutes = Math.floor(value / 60) % 60;
  const seconds = value % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}
