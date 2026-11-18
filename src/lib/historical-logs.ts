import { injectionLogModule, injectionLogEvent, injectionLogSummary } from "./injection-log";
import type { HistoricalLogRecord, HistoryCursor, HistoryFilters, MachineLog } from "./types";

export type MatchingHistoryChunk = {
  countedRecords?: number | null;
  logs: MachineLog[];
  nextCursor: HistoryCursor | null;
};

export function historyFiltersActive(filters: HistoryFilters): boolean {
  return Boolean(
    filters.startDate
    || filters.endDate
    || (filters.level && filters.level !== "all")
    || filters.moduleId !== undefined
    || filters.eventCode !== undefined,
  );
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function formatStoredDate(dateYyyymmdd: number) {
  if (dateYyyymmdd === 0) return "--";
  const raw = String(dateYyyymmdd).padStart(8, "0");
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function formatStoredTime(dateYyyymmdd: number, timestampSec: number, profileId?: number) {
  if (profileId === 2 || profileId === 3) {
    // The pump stores seconds within the day, independently of its calendar.
    // An unavailable date must not hide a time that is present in the record.
    if (!Number.isInteger(timestampSec) || timestampSec < 0 || timestampSec >= 24 * 60 * 60) return "--";
    const hours = Math.floor(timestampSec / 3600);
    const minutes = Math.floor((timestampSec % 3600) / 60);
    const seconds = timestampSec % 60;
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  if (dateYyyymmdd === 0 || timestampSec === 0) return "--";
  const date = new Date(timestampSec * 1000);
  if (Number.isNaN(date.getTime())) return "--";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function historicalLogToMachineLog(log: HistoricalLogRecord, profileId?: number): MachineLog {
  const date = formatStoredDate(log.dateYyyymmdd);
  const time = formatStoredTime(log.dateYyyymmdd, log.timestampSec, profileId);
  return {
    id: `stored-${log.dateYyyymmdd}-${log.recordIndex}`,
    date,
    time,
    level: log.level,
    module: profileId === 3 ? injectionLogModule(log.code >> 8) : log.module,
    event: profileId === 3 ? injectionLogEvent(log.code) : log.eventName,
    summary: profileId === 3 ? injectionLogSummary(log.code, log.arg0, log.arg1, log.injection) : log.summary,
    integrity: profileId === 3 ? "需复核" : "已校验",
    source: "stored",
    history: {
      dateYyyymmdd: log.dateYyyymmdd,
      recordIndex: log.recordIndex,
      timestampSec: log.timestampSec,
    },
    deviceEvent: {
      code: log.code,
      arg0: log.arg0,
      arg1: log.arg1,
    },
  };
}

export function formatLogTimestamp(log: Pick<MachineLog, "date" | "time">): string {
  const date = log.date.trim();
  const time = log.time.trim();
  return [date, time].filter((part) => part && part !== "--").join(" ") || "--";
}

export async function loadMatchingHistoryPage(
  cursor: HistoryCursor | null,
  pageSize: number,
  loadChunk: (cursor: HistoryCursor | null, remaining: number) => Promise<MatchingHistoryChunk>,
): Promise<MatchingHistoryChunk> {
  const logs: MachineLog[] = [];
  let nextCursor = cursor;

  do {
    const chunk = await loadChunk(nextCursor, pageSize - logs.length);
    logs.push(...chunk.logs);
    nextCursor = chunk.nextCursor;
  } while (logs.length < pageSize && nextCursor !== null);

  return { logs, nextCursor };
}

export async function countMatchingHistoryRecords(
  loadChunk: (cursor: HistoryCursor | null) => Promise<MatchingHistoryChunk>,
  initialPage?: MatchingHistoryChunk,
): Promise<number> {
  let cursor = initialPage?.nextCursor ?? null;
  let count = initialPage?.logs.length ?? 0;
  if (initialPage && cursor === null) return count;

  do {
    const chunk = await loadChunk(cursor);
    count += chunk.countedRecords ?? chunk.logs.length;
    cursor = chunk.nextCursor;
  } while (cursor !== null);

  return count;
}

/** Choose only aggregates actually exposed by the firmware's log interfaces. */
export function historyCountSource(filters: HistoryFilters, profileId: number): "days" | "modules" | "records" {
  if (profileId !== 1 && profileId !== 2 || filters.level !== "all" || filters.eventCode !== undefined) return "records";
  if (filters.moduleId === undefined) return "days";
  return !filters.startDate && !filters.endDate ? "modules" : "records";
}

/** Continue from the nearest known page boundary, preserving its device snapshot. */
export function historyPageStart(
  cursors: ReadonlyArray<HistoryCursor | null | undefined>,
  targetIndex: number,
  pageSize: number,
): { cursor: HistoryCursor | null; skipRecords: number } {
  for (let index = Math.min(targetIndex, cursors.length - 1); index >= 0; index -= 1) {
    const cursor = cursors[index];
    if (cursor === undefined) continue;
    if (index > 0 && cursor === null) throw new Error("History page cursor unavailable");
    return { cursor, skipRecords: (targetIndex - index) * pageSize };
  }
  throw new Error("History page cursor unavailable");
}

export const HISTORY_PAGE_SIZE = 10;
export const HISTORY_EXPORT_BATCH_SIZE = 50;

export function historyTotalPages(totalRecords: number | null | undefined) {
  if (totalRecords == null) return null;
  return Math.max(1, Math.ceil(Math.max(0, totalRecords ?? 0) / HISTORY_PAGE_SIZE));
}

export function historyTargetPage(
  action: "reset" | "next" | "previous" | number,
  currentPage: number,
  totalPages: number | null,
) {
  const requested = typeof action === "number"
    ? action
    : action === "next" ? currentPage + 1 : action === "previous" ? currentPage - 1 : 1;
  return Math.max(1, totalPages === null ? requested : Math.min(requested, totalPages));
}
