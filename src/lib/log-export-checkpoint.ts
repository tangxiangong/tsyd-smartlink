import type { I18nKey, Locale } from "./i18n";
import type { LogExportContext, LogExportFileOwnership, LogExportFormat } from "./commands";
import type { HistoryCursor, HistoryFilters } from "./types";

export type LogExportCheckpointStatus = "running" | "paused" | "interrupted";

export type LogExportCheckpoint = {
  version: 1;
  recordOrder?: "newest-first";
  /** 通过设备保存的快照导出无线历史时使用的非零标识。 */
  wirelessSnapshotToken?: number;
  operationId?: string;
  deviceKey: string;
  path: string;
  format: LogExportFormat;
  fileOwnership?: LogExportFileOwnership;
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

export interface LogExportCheckpointStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const LOG_EXPORT_STORAGE_PREFIX = "tsyd-smartlink.log-export.v1:";

/**
 * 判断当前连接能否继续读取断点对应的设备历史。
 * @param checkpoint 最近提交的断点；设备读取已完成时只需本地生成文件。
 * @param transport 当前设备连接采用的传输方式。
 * @returns 需要切换连接时的提示键，或可继续时的 null。
 */
export function exportResumeTransportHint(
  checkpoint: LogExportCheckpoint,
  transport: LogExportContext["transport"],
): I18nKey | null {
  if (checkpoint.readComplete) return null;
  const original = checkpoint.context.transport;
  if (checkpoint.wirelessSnapshotToken !== undefined || original === "bluetooth" || original === "wifi") {
    return transport === "wifi" || transport === "bluetooth" ? null : "logs.exportNeedsWireless";
  }
  if (original === "serial") return transport === "serial" ? null : "logs.exportNeedsSerial";
  return checkpoint.cursor !== null || checkpoint.scanned > 0 ? "logs.exportUnknownTransport" : null;
}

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
  storage: LogExportCheckpointStorage,
): void {
  storage.setItem(logExportCheckpointStorageKey(checkpoint.deviceKey), serializeLogExportCheckpoint(checkpoint));
}

export function serializeLogExportCheckpoint(checkpoint: LogExportCheckpoint): string {
  return JSON.stringify({
    ...checkpoint,
    ...(checkpoint.context.profileId === 3 ? { recordOrder: "newest-first" } : {}),
  });
}

export function loadLogExportCheckpoint(
  deviceKey: string,
  storage: Pick<LogExportCheckpointStorage, "getItem">,
): LogExportCheckpoint | null {
  const raw = storage.getItem(logExportCheckpointStorageKey(deviceKey));
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isCheckpoint(value) && value.deviceKey === deviceKey ? value : null;
  } catch {
    return null;
  }
}

export function loadStoredLogExportCheckpoint(key: string, value: string): LogExportCheckpoint | null {
  if (!key.startsWith(LOG_EXPORT_STORAGE_PREFIX)) return null;
  try {
    const deviceKey = decodeURIComponent(key.slice(LOG_EXPORT_STORAGE_PREFIX.length));
    return loadLogExportCheckpoint(deviceKey, { getItem: () => value });
  } catch {
    return null;
  }
}

export function clearLogExportCheckpoint(
  deviceKey: string,
  storage: LogExportCheckpointStorage,
): void {
  storage.removeItem(logExportCheckpointStorageKey(deviceKey));
}

export function logExportCheckpointStorageKey(deviceKey: string): string {
  return `${LOG_EXPORT_STORAGE_PREFIX}${encodeURIComponent(deviceKey)}`;
}

/** 同一个设备跨传输共享断点，文件在导出暂停或设备离线时仍归该断点所有。 */
export function createLogExportReservations(
  savedCheckpoints: () => Iterable<LogExportCheckpoint>,
  pathKey: (path: string) => Promise<string>,
) {
  const activeDevices = new Set<string>();
  const activeFiles = new Set<string>();

  return function reserve(deviceKey: string) {
    if (activeDevices.has(deviceKey)) throw new Error("该设备的日志导出正在处理中");
    activeDevices.add(deviceKey);
    const heldFiles: string[] = [];
    const savedPaths = () => [...savedCheckpoints()].filter(saved => saved.deviceKey !== deviceKey)
      .flatMap(saved => exportPaths(saved.path, saved.format));
    return {
      async claimPath(path: string, format: LogExportFormat) {
        const paths = exportPaths(path, format);
        const keys = await Promise.all(paths.map(pathKey));
        if (new Set(keys).size !== keys.length) throw new Error("导出文件和暂存文件指向同一路径");

        for (;;) {
          const saved = savedPaths();
          // 外置盘未挂载时按原路径判重，其他磁盘的任务可继续。
          const savedKeys = new Set(await Promise.all(saved.map(file => pathKey(file).catch(() => file))));
          const latest = savedPaths();
          // 路径解析期间，运行中的任务可能刚把文件交给一个新的持久化断点。
          if (latest.length !== saved.length || latest.some((file, index) => file !== saved[index])) continue;
          if (keys.some(key => activeFiles.has(key) || savedKeys.has(key)) ||
              paths.some(file => saved.includes(file))) throw new Error("导出路径已被另一项日志导出占用");
          for (const key of keys) {
            activeFiles.add(key);
            heldFiles.push(key);
          }
          return;
        }
      },
      release() {
        for (const key of heldFiles) activeFiles.delete(key);
        activeDevices.delete(deviceKey);
      },
    };
  };
}

function exportPaths(path: string, format: LogExportFormat): string[] {
  return format === "xlsx" ? [path, `${path}.rows.tsv.tmp`] : [path];
}

function isCheckpoint(value: unknown): value is LogExportCheckpoint {
  if (!value || typeof value !== "object") return false;
  const checkpoint = value as Partial<LogExportCheckpoint>;
  return (
    checkpoint.version === 1 &&
    (checkpoint.wirelessSnapshotToken === undefined || (
      isNonNegativeInteger(checkpoint.wirelessSnapshotToken)
      && checkpoint.wirelessSnapshotToken >= 1 && checkpoint.wirelessSnapshotToken <= 0xffffffff
    )) &&
    (checkpoint.operationId === undefined || (typeof checkpoint.operationId === "string" && checkpoint.operationId.length <= 128)) &&
    typeof checkpoint.deviceKey === "string" &&
    typeof checkpoint.path === "string" && checkpoint.path.length > 0 &&
    ["csv", "txt", "xlsx"].includes(checkpoint.format ?? "") &&
    (checkpoint.fileOwnership === undefined || isFileOwnership(checkpoint.fileOwnership)) &&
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

function isFileOwnership(value: unknown): value is LogExportFileOwnership {
  if (!value || typeof value !== "object") return false;
  const { stream, workbook, workbookToken } = value as Partial<LogExportFileOwnership>;
  return typeof stream === "string" && stream.length > 0 && stream.length <= 256 &&
    (workbook === null || (typeof workbook === "string" && workbook.length > 0 && workbook.length <= 256)) &&
    (workbookToken === null || (typeof workbookToken === "string" && workbookToken.length === 36));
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
