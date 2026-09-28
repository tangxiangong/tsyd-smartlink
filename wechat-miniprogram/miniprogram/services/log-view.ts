import type { HistoricalLogRecord, HistoryCursor, HistoryFilters, MachineLog } from "./types";

export const DEFAULT_LOG_PAGE_SIZE = 10;

export function historyTotalPages(totalRecords: number | null | undefined): number | null {
  if (totalRecords == null) return null;
  return Math.max(1, Math.ceil(Math.max(0, totalRecords) / DEFAULT_LOG_PAGE_SIZE));
}

export interface MatchingHistoryChunk {
  countedRecords?: number | null;
  records: HistoricalLogRecord[];
  nextCursor: HistoryCursor | null;
}

export function historyFiltersActive(filters: HistoryFilters): boolean {
  return Boolean(
    filters.startDate
    || filters.endDate
    || filters.level !== "all"
    || filters.moduleId !== undefined
    || filters.eventCode !== undefined,
  );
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
  const records: HistoricalLogRecord[] = [];
  let nextCursor = cursor;

  do {
    const chunk = await loadChunk(nextCursor, pageSize - records.length);
    records.push(...chunk.records);
    nextCursor = chunk.nextCursor;
  } while (records.length < pageSize && nextCursor !== null);

  return { records, nextCursor };
}

export async function countMatchingHistoryRecords(
  loadChunk: (cursor: HistoryCursor | null) => Promise<MatchingHistoryChunk>,
  initialPage?: MatchingHistoryChunk,
): Promise<number> {
  let cursor = initialPage?.nextCursor ?? null;
  let count = initialPage?.records.length ?? 0;
  if (initialPage && cursor === null) return count;

  do {
    const chunk = await loadChunk(cursor);
    count += chunk.countedRecords ?? chunk.records.length;
    cursor = chunk.nextCursor;
  } while (cursor !== null);

  return count;
}

export interface LogPage<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

export type PaginationItem = number | "ellipsis-start" | "ellipsis-end";

export function paginateLogs<T>(
  logs: readonly T[],
  requestedPage: number,
  pageSize = DEFAULT_LOG_PAGE_SIZE,
): LogPage<T> {
  const safePageSize = Number.isFinite(pageSize)
    ? Math.max(1, Math.trunc(pageSize))
    : DEFAULT_LOG_PAGE_SIZE;
  const totalItems = logs.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const normalizedPage = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1;
  const page = Math.min(totalPages, Math.max(1, normalizedPage));
  const offset = (page - 1) * safePageSize;
  const items = logs.slice(offset, offset + safePageSize);

  return {
    items,
    page,
    pageSize: safePageSize,
    totalItems,
    totalPages,
    startIndex: items.length === 0 ? 0 : offset + 1,
    endIndex: offset + items.length,
  };
}

export function paginationItems(currentPage: number, totalPages: number): PaginationItem[] {
  if (totalPages <= 1) return [1];
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);

  const page = Math.min(totalPages, Math.max(1, Math.trunc(currentPage)));
  let windowStart = Math.max(2, page - 1);
  let windowEnd = Math.min(totalPages - 1, page + 1);

  if (page <= 4) windowEnd = 5;
  if (page >= totalPages - 3) windowStart = totalPages - 4;

  const items: PaginationItem[] = [1];
  if (windowStart > 2) items.push("ellipsis-start");
  for (let pageNumber = windowStart; pageNumber <= windowEnd; pageNumber += 1) {
    items.push(pageNumber);
  }
  if (windowEnd < totalPages - 1) items.push("ellipsis-end");
  items.push(totalPages);
  return items;
}

export function machineLogMatchesFilters(
  log: MachineLog,
  filters: HistoryFilters,
): boolean {
  return (
    (!(filters.startDate || filters.endDate) || log.date !== "--") &&
    (!filters.startDate || log.date >= filters.startDate) &&
    (!filters.endDate || log.date <= filters.endDate) &&
    (filters.level === "all" || log.level === filters.level) &&
    (filters.moduleId === undefined || (log.deviceEvent?.code ?? -1) >> 8 === filters.moduleId) &&
    (filters.eventCode === undefined || log.deviceEvent?.code === filters.eventCode)
  );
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
