import type { Locale } from "./i18n";
import type { LogExportContext, LogExportFormat } from "./tauri-commands";
import type { HistoryCursor, HistoryFilters } from "./types";

export type LogExportCheckpointStatus = "running" | "paused" | "interrupted";

export type LogExportCheckpoint = {
  version: 1;
  recordOrder?: "newest-first";
  operationId?: string;
  deviceKey: string;
  path: string;
  format: LogExportFormat;
  cursor: HistoryCursor | null;
  committedBytes: number;
  readComplete: boolean;
  scanned: number;
  matched: number;
  total: number;
  activeElapsedMs: number;
  filters: HistoryFilters;
  locale: Locale;
  context: LogExportContext;
  status: LogExportCheckpointStatus;
};

export type LogExportCheckpointStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STORAGE_PREFIX = "tsyd-smartlink.log-export.v1:";
export const LOG_EXPORT_CHECKPOINT_CHANGED_EVENT = "tsyd-log-export-checkpoint-changed";

export function logExportDeviceKey(context: LogExportContext): string {
  const productNumber = context.productNumber?.trim();
  if (productNumber) return `product:${productNumber}`;
  return [
    "endpoint",
    context.profileId ?? "unknown",
    context.transport ?? "unknown",
    context.address.trim(),
  ].join(":");
}

export function saveLogExportCheckpoint(
  checkpoint: LogExportCheckpoint,
  storage: LogExportCheckpointStorage = window.localStorage,
): void {
  storage.setItem(storageKey(checkpoint.deviceKey), JSON.stringify({
    ...checkpoint,
    ...(checkpoint.context.profileId === 3 ? { recordOrder: "newest-first" } : {}),
  }));
  notifyCheckpointChanged(checkpoint.deviceKey);
}

export function loadLogExportCheckpoint(
  deviceKey: string,
  storage: LogExportCheckpointStorage = window.localStorage,
): LogExportCheckpoint | null {
  const raw = storage.getItem(storageKey(deviceKey));
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isCheckpoint(value) && value.deviceKey === deviceKey ? value : null;
  } catch {
    return null;
  }
}

export function clearLogExportCheckpoint(
  deviceKey: string,
  storage: LogExportCheckpointStorage = window.localStorage,
): void {
  storage.removeItem(storageKey(deviceKey));
  notifyCheckpointChanged(deviceKey);
}

function storageKey(deviceKey: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(deviceKey)}`;
}

function isCheckpoint(value: unknown): value is LogExportCheckpoint {
  if (!value || typeof value !== "object") return false;
  const checkpoint = value as Partial<LogExportCheckpoint>;
  return (
    checkpoint.version === 1 &&
    (checkpoint.operationId === undefined || (typeof checkpoint.operationId === "string" && checkpoint.operationId.length <= 128)) &&
    typeof checkpoint.deviceKey === "string" &&
    typeof checkpoint.path === "string" && checkpoint.path.length > 0 &&
    ["csv", "txt", "xlsx"].includes(checkpoint.format ?? "") &&
    isCursor(checkpoint.cursor) &&
    isNonNegativeInteger(checkpoint.committedBytes) &&
    typeof checkpoint.readComplete === "boolean" &&
    (!checkpoint.readComplete || checkpoint.cursor === null) &&
    isNonNegativeInteger(checkpoint.scanned) &&
    isNonNegativeInteger(checkpoint.matched) &&
    isNonNegativeInteger(checkpoint.total) &&
    isNonNegativeInteger(checkpoint.activeElapsedMs) &&
    isFilters(checkpoint.filters) &&
    (checkpoint.locale === "zh-CN" || checkpoint.locale === "en") &&
    isContext(checkpoint.context) &&
    (checkpoint.context.profileId !== 3 || checkpoint.recordOrder === "newest-first") &&
    ["running", "paused", "interrupted"].includes(checkpoint.status ?? "")
  );
}

export function estimateLogExportRemainingSeconds(
  scanned: number,
  total: number,
  activeElapsedMs: number,
): number | null {
  if (scanned <= 0 || total <= 0 || activeElapsedMs <= 0) return null;
  const remaining = Math.max(0, total - scanned);
  if (remaining === 0) return 0;
  const recordsPerSecond = scanned / (activeElapsedMs / 1_000);
  if (!Number.isFinite(recordsPerSecond) || recordsPerSecond <= 0) return null;
  return Math.max(1, Math.ceil(remaining / recordsPerSecond));
}

function isCursor(value: unknown): value is HistoryCursor | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const cursor = value as Partial<HistoryCursor>;
  return isNonNegativeInteger(cursor.dayIndex) && isNonNegativeInteger(cursor.recordOffset);
}

function isFilters(value: unknown): value is HistoryFilters {
  if (!value || typeof value !== "object") return false;
  const filters = value as Partial<HistoryFilters>;
  // A checkpoint with removed filter fields cannot safely resume into the same file.
  if (Object.keys(filters).some((key) => !["startDate", "endDate", "level", "moduleId", "eventCode"].includes(key))) return false;
  return (
    typeof filters.startDate === "string" &&
    typeof filters.endDate === "string" &&
    ["all", "INFO", "WARN", "ERROR", "DEBUG"].includes(filters.level ?? "") &&
    (filters.moduleId === undefined || (
      isNonNegativeInteger(filters.moduleId) && filters.moduleId >= 1 && filters.moduleId <= 7
    )) &&
    (filters.eventCode === undefined || isNonNegativeInteger(filters.eventCode))
  );
}

function isContext(value: unknown): value is LogExportContext {
  if (!value || typeof value !== "object") return false;
  const context = value as Partial<LogExportContext>;
  return (
    typeof context.deviceAlias === "string" &&
    (context.productNumber === null || typeof context.productNumber === "string") &&
    typeof context.advertisedName === "string" &&
    (context.profileId === null || typeof context.profileId === "number") &&
    (context.transport === null || context.transport === "bluetooth" || context.transport === "wifi" || context.transport === "serial") &&
    typeof context.address === "string" &&
    typeof context.firmware === "string" &&
    typeof context.protocolVersion === "string"
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function notifyCheckpointChanged(deviceKey: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(LOG_EXPORT_CHECKPOINT_CHANGED_EVENT, { detail: { deviceKey } }));
}
