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
  countOnly?: boolean;
  skipRecords?: number;
}

/** Shared history directory operations and, for record queries, a way to read records. */
export type HistoryPageSource = {
  /** Indicates that this request still belongs to the active session or page. */
  isCurrent: () => boolean;
  /** Reads the directory entry at the given position. */
  requestDay: (dayIndex: number) => Promise<LogDayPayload>;
} & ({
  /** Reads one record at a physical index. */
  requestRecord: (dateYyyymmdd: number, recordIndex: number) => Promise<HistoricalLogRecord>;
  /** The single-record reader cannot request multiple records. */
  requestRecords?: never;
} | {
  /** A batch reader requests ranges instead of individual records. */
  requestRecord?: never;
  /** Device limit for a single record range. */
  maxBatchRecords: number;
  /** Returns each validated batch so export can commit it before reading more. */
  stopAfterBatch: boolean;
  /** Reads exactly count descending records starting at the specified physical index. */
  requestRecords: (dateYyyymmdd: number, highIndex: number, count: number) => Promise<HistoricalLogRecord[]>;
} | {
  /** Metadata-only queries access the directory without reading records. */
  requestRecord?: never;
  /** Metadata-only queries do not open a record batch. */
  requestRecords?: never;
});

let nextHistoryRequestId = 1;

export function allocateHistoryRequestId(): number {
  const requestId = nextHistoryRequestId;
  nextHistoryRequestId += 1;
  return requestId;
}

/**
 * Checks the requested filters and metadata-only options before opening a device snapshot.
 * @param request Requested page and filters for the device profile.
 * @throws If a filter or metadata-only option is invalid.
 */
export function validateHistoryPageRequest(request: HistoryPageRequest): void {
  validateHistoryFilters(request.filters, request.profileId ?? 1);
  if ((request.countOnly || request.skipRecords) && (request.profileId === INJECTION_PROFILE_ID || request.filters.level !== "all" ||
      request.filters.moduleId !== undefined || request.filters.eventCode !== undefined || (request.countOnly && request.cursor !== null))) {
    throw new Error("目录定位仅支持日期筛选，目录计数必须从头开始");
  }
  if (!Number.isInteger(request.skipRecords ?? 0) || (request.skipRecords ?? 0) < 0) throw new Error("日志分页位置无效");
}

/**
 * Reads history in descending physical order within each device directory entry.
 * @param request Page size, scan limit, filter, and starting position.
 * @param source Current session's directory and record requests.
 * @returns The results, scanned count, and cursor for the next read.
 * @throws If the query becomes obsolete or the device cannot supply the requested history.
 */
export async function loadDeviceHistoryPage(
  request: HistoryPageRequest,
  source: HistoryPageSource,
): Promise<HistoryPage> {
  validateHistoryPageRequest(request);
  ensureCurrent(source);
  let skipRecords = request.skipRecords ?? 0;
  let countedRecords = request.countOnly ? 0 : undefined;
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
    const date = yyyymmddToIso(day.dateYyyymmdd);
    const dateBuckets = request.profileId !== INJECTION_PROFILE_ID;
    if (dateBuckets && request.filters.startDate && date < request.filters.startDate) break;
    if (dateBuckets && ((day.dateYyyymmdd === 0 && (request.filters.startDate || request.filters.endDate)) ||
        (request.filters.endDate && date > request.filters.endDate))) {
      advanceDay(cursor, day.dateYyyymmdd);
      continue;
    }
    if (cursor.dateYyyymmdd == null) {
      cursor.dateYyyymmdd = day.dateYyyymmdd;
      cursor.snapshotRecordCount = day.recordCount;
    }
    const snapshotRecordCount = cursor.snapshotRecordCount ?? day.recordCount;
    if (day.recordCount < snapshotRecordCount || cursor.recordOffset > snapshotRecordCount) {
      throw new Error("日志日期内容已变化，请重新查询");
    }

    if (countedRecords !== undefined) {
      countedRecords += snapshotRecordCount;
      cursor.recordOffset = snapshotRecordCount;
    }
    const skipped = Math.min(skipRecords, snapshotRecordCount - cursor.recordOffset);
    skipRecords -= skipped;
    cursor.recordOffset += skipped;
    while (cursor.recordOffset < snapshotRecordCount) {
      ensureCurrent(source);
      // Match the pump screen by physical index, including records after RTC rollback.
      const recordIndex = snapshotRecordCount - 1 - cursor.recordOffset;
      const count = source.requestRecords
        ? Math.min(source.maxBatchRecords, snapshotRecordCount - cursor.recordOffset, pageSize - records.length, scanSize - scannedRecords)
        : 1;
      let loaded: HistoricalLogRecord[];
      if (source.requestRecords) {
        loaded = await source.requestRecords(day.dateYyyymmdd, recordIndex, count);
      } else if (source.requestRecord) {
        loaded = [await source.requestRecord(day.dateYyyymmdd, recordIndex)];
      } else {
        throw new Error("缺少日志记录读取方式");
      }
      ensureCurrent(source);
      if (loaded.length !== count) throw new Error("设备返回的日志条数与请求不一致");
      cursor.recordOffset += count;
      scannedRecords += count;
      for (const record of loaded) {
        if (historyRecordMatchesFilters(record, request.filters)) records.push(record);
      }

      if ((source.requestRecords && source.stopAfterBatch) || records.length >= pageSize || scannedRecords >= scanSize) {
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

  return { records, nextCursor: null, scannedRecords, ...(countedRecords === undefined ? {} : { countedRecords }) };
}

export function historyRecordMatchesFilters(
  record: HistoricalLogRecord,
  filters: HistoryFilters,
): boolean {
  const date = yyyymmddToIso(record.dateYyyymmdd);
  return (!(filters.startDate || filters.endDate) || record.dateYyyymmdd !== 0) &&
    (!filters.startDate || date >= filters.startDate) &&
    (!filters.endDate || date <= filters.endDate) &&
    (filters.level === "all" || record.level === filters.level) &&
    (filters.moduleId === undefined || record.code >> 8 === filters.moduleId) &&
    (filters.eventCode === undefined || record.code === filters.eventCode);
}

function validateHistoryFilters(filters: HistoryFilters, profileId: number): void {
  if (filters.startDate && !validIsoDate(filters.startDate)) throw new Error("日志开始日期无效");
  if (filters.endDate && !validIsoDate(filters.endDate)) throw new Error("日志结束日期无效");
  if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
    throw new Error("日志开始日期不能晚于结束日期");
  }
  if (!["all", "INFO", "WARN", "ERROR", "DEBUG"].includes(filters.level)) {
    throw new Error("日志级别筛选无效");
  }
  const maxModule = profileId === 3 ? 4 : profileId === INFUSION_PROFILE_ID ? 2 : 7;
  if (filters.moduleId !== undefined && (!Number.isInteger(filters.moduleId) || filters.moduleId < 1 || filters.moduleId > maxModule)) {
    throw new Error("日志模块筛选无效");
  }
  if (filters.moduleId !== undefined && filters.eventCode !== undefined &&
      filters.moduleId !== (filters.eventCode >> 8)) {
    throw new Error("日志模块与事件筛选不一致");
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 2024 || year > 2099 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function yyyymmddToIso(value: number): string {
  if (value === 0) return "--";
  const text = String(value).padStart(8, "0");
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}
