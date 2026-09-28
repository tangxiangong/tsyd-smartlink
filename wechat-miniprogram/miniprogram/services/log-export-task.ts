import { allocateHistoryRequestId, type HistoryPageRequest } from "./history-page";
import {
  LogTextExporter,
  LogXlsxExporter,
  logExportFilePath,
  type LogExportContext,
  type LogExportFormat,
  type StreamingLogExporter,
} from "./log-xlsx-export";
import type { DeviceProfile, HistoryCursor, HistoryFilters, HistoryPage } from "./types";
import { historicalLogToMachineLog } from "../state/app-store";
import { loadBleHistoryPage } from "../transports/ble-transport";
import { loadWifiHistoryPage } from "../transports/wifi-transport";
import { estimateLogExportRemainingSeconds, logExportDeviceKey } from "./log-export-progress";

export type LogExportTaskStatus =
  | "idle"
  | "running"
  | "pausing"
  | "paused"
  | "interrupted"
  | "canceling"
  | "finishing"
  | "finished"
  | "failed";

export interface LogExportTaskSnapshot {
  status: LogExportTaskStatus;
  deviceKey: string | null;
  filePath: string;
  format: LogExportFormat | null;
  scanned: number;
  matched: number;
  total: number;
  etaSeconds: number | null;
  error: unknown;
  failure: "none" | "no-records" | "history-changed" | "write";
}

interface LogExportCheckpoint {
  version: 1;
  recordOrder?: "newest-first";
  deviceKey: string;
  filePath: string;
  format: LogExportFormat;
  cursor: HistoryCursor | null;
  committedBytes: number;
  readComplete: boolean;
  scanned: number;
  matched: number;
  total: number;
  activeElapsedMs: number;
  filters: HistoryFilters;
  context: LogExportContext;
  status: "running" | "paused" | "interrupted";
}

type Listener = (snapshot: LogExportTaskSnapshot) => void;
type Control = "run" | "pause" | "cancel";

const STORAGE_PREFIX = "tsyd-smartlink.log-export.v1:";
const idleSnapshot: LogExportTaskSnapshot = {
  status: "idle",
  deviceKey: null,
  filePath: "",
  format: null,
  scanned: 0,
  matched: 0,
  total: 0,
  etaSeconds: null,
  error: null,
  failure: "none",
};

class LogExportTaskManager {
  private snapshot: LogExportTaskSnapshot = idleSnapshot;
  private checkpoint: LogExportCheckpoint | null = null;
  private exporter: StreamingLogExporter | null = null;
  private readonly listeners = new Set<Listener>();
  private control: Control = "run";
  private running = false;
  private activeStartedAt: number | null = null;
  private etaTimer: ReturnType<typeof setInterval> | null = null;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): LogExportTaskSnapshot {
    return this.snapshot;
  }

  restore(profile: DeviceProfile): LogExportTaskSnapshot {
    const deviceKey = logExportDeviceKey(profile);
    if (this.checkpoint?.deviceKey === deviceKey) return this.snapshot;
    if (this.checkpoint) return this.snapshot;
    const checkpoint = loadCheckpoint(deviceKey);
    if (!checkpoint) return this.snapshot;
    this.checkpoint = checkpoint.status === "running"
      ? { ...checkpoint, status: "interrupted" }
      : checkpoint;
    saveCheckpoint(this.checkpoint);
    this.publishFromCheckpoint(this.checkpoint, this.checkpoint.status);
    return this.snapshot;
  }

  async start(
    profile: DeviceProfile,
    filters: HistoryFilters,
    format: LogExportFormat,
    total: number,
  ): Promise<void> {
    if (this.checkpoint || this.running) throw new Error("已有日志导出任务");
    const context = exportContext(profile);
    const checkpoint: LogExportCheckpoint = {
      version: 1,
      deviceKey: logExportDeviceKey(profile),
      filePath: logExportFilePath(context, format),
      format,
      cursor: null,
      committedBytes: 0,
      readComplete: false,
      scanned: 0,
      matched: 0,
      total,
      activeElapsedMs: 0,
      filters,
      context,
      status: "running",
    };
    const exporter = createExporter(checkpoint);
    await exporter.start();
    checkpoint.committedBytes = exporter.committedBytes;
    try {
      saveCheckpoint(checkpoint);
    } catch (error) {
      await exporter.abort().catch(() => undefined);
      throw error;
    }
    this.exporter = exporter;
    this.checkpoint = checkpoint;
    await this.run(profile);
  }

  pause(): void {
    if (!this.running || !this.checkpoint) return;
    this.control = "pause";
    this.publish({ ...this.snapshot, status: "pausing" });
  }

  async resume(profile: DeviceProfile): Promise<void> {
    this.restore(profile);
    if (!this.checkpoint || this.checkpoint.deviceKey !== logExportDeviceKey(profile) || this.running) return;
    if (!this.exporter) {
      const exporter = createExporter(this.checkpoint);
      try {
        await exporter.resume(this.checkpoint.committedBytes, this.checkpoint.readComplete);
        this.exporter = exporter;
      } catch (error) {
        await exporter.abort().catch(() => undefined);
        clearCheckpoint(this.checkpoint.deviceKey);
        this.checkpoint = null;
        this.publish({ ...this.snapshot, status: "failed", error, failure: "write" });
        return;
      }
    }
    await this.run(profile);
  }

  async cancel(): Promise<void> {
    if (!this.checkpoint) return;
    if (this.running) {
      this.control = "cancel";
      this.publish({ ...this.snapshot, status: "canceling" });
      return;
    }
    await this.cancelCommittedTask();
  }

  acknowledgeFinished(): void {
    if (this.snapshot.status !== "finished" && this.snapshot.status !== "failed") return;
    this.publish(idleSnapshot);
  }

  private async run(profile: DeviceProfile): Promise<void> {
    if (!this.checkpoint || !this.exporter || this.running) return;
    this.running = true;
    this.control = "run";
    this.activeStartedAt = Date.now();
    this.startEtaTimer();
    let stage: "reading" | "writing" | "finishing" = "reading";
    const requestId = allocateHistoryRequestId();

    try {
      this.checkpoint = { ...this.checkpoint, status: "running" };
      saveCheckpoint(this.checkpoint);
      this.publishFromCheckpoint(this.checkpoint, "running");

      while (this.checkpoint && !this.checkpoint.readComplete) {
        if (this.currentControl() === "cancel") {
          await this.cancelCommittedTask();
          return;
        }
        if (this.currentControl() === "pause") {
          this.checkpoint = { ...this.stopActiveClock(this.checkpoint), status: "paused" };
          saveCheckpoint(this.checkpoint);
          this.publishFromCheckpoint(this.checkpoint, "paused");
          return;
        }

        stage = "reading";
        const request: HistoryPageRequest = {
          requestId,
          cursor: this.checkpoint.cursor,
          filters: this.checkpoint.filters,
          pageSize: 50,
          scanSize: 50,
        };
        const result: HistoryPage = profile.transport === "bluetooth"
          ? await loadBleHistoryPage(profile.address, request)
          : await loadWifiHistoryPage(profile.address, request);

        // A pause/cancel keeps the last cursor that is known to be on disk.
        if (this.currentControl() !== "run") continue;

        stage = "writing";
        const logs = result.records.map(historicalLogToMachineLog);
        await this.exporter.appendLogs(logs);
        this.checkpoint = {
          ...this.stopActiveClock(this.checkpoint),
          cursor: result.nextCursor,
          committedBytes: this.exporter.committedBytes,
          readComplete: result.nextCursor === null,
          scanned: this.checkpoint.scanned + result.scannedRecords,
          matched: this.checkpoint.matched + logs.length,
          status: "running",
        };
        this.activeStartedAt = Date.now();
        saveCheckpoint(this.checkpoint);
        this.publishFromCheckpoint(this.checkpoint, "running");

      }

      if (!this.checkpoint) return;
      if (this.currentControl() === "cancel") {
        await this.cancelCommittedTask();
        return;
      }
      if (this.currentControl() === "pause") {
        this.checkpoint = { ...this.stopActiveClock(this.checkpoint), status: "paused" };
        saveCheckpoint(this.checkpoint);
        this.publishFromCheckpoint(this.checkpoint, "paused");
        return;
      }

      this.activeStartedAt = null;
      if (this.checkpoint.matched === 0) {
        await this.exporter.abort();
        clearCheckpoint(this.checkpoint.deviceKey);
        this.checkpoint = null;
        this.exporter = null;
        this.publish({ ...this.snapshot, status: "failed", failure: "no-records" });
        return;
      }

      stage = "finishing";
      this.publishFromCheckpoint(this.checkpoint, "finishing");
      const filePath = await this.exporter.finish();
      if (this.currentControl() === "cancel") {
        await this.cancelCommittedTask();
        return;
      }
      const finished = this.checkpoint;
      clearCheckpoint(finished.deviceKey);
      this.checkpoint = null;
      this.exporter = null;
      this.publish({
        ...this.snapshot,
        status: "finished",
        filePath,
        format: finished.format,
        scanned: finished.scanned,
        matched: finished.matched,
        etaSeconds: 0,
      });
      return;
    } catch (error) {
      if (!this.checkpoint) return;
      this.checkpoint = this.stopActiveClock(this.checkpoint);
      if (stage === "reading") {
        if (isNonResumableHistoryCursorError(error)) {
          const exporter = this.exporter;
          if (exporter) await exporter.abort().catch(() => undefined);
          clearCheckpoint(this.checkpoint.deviceKey);
          this.checkpoint = null;
          this.exporter = null;
          this.publish({ ...this.snapshot, status: "failed", error, failure: "history-changed" });
          return;
        }
        this.checkpoint = { ...this.checkpoint, status: "interrupted" };
        try {
          saveCheckpoint(this.checkpoint);
          this.publishFromCheckpoint(this.checkpoint, "interrupted", error);
        } catch (checkpointError) {
          const exporter = this.exporter;
          if (exporter) await exporter.abort().catch(() => undefined);
          clearCheckpoint(this.checkpoint.deviceKey);
          this.checkpoint = null;
          this.exporter = null;
          this.publish({ ...this.snapshot, status: "failed", error: checkpointError, failure: "write" });
        }
      } else {
        const exporter = this.exporter;
        if (exporter) await exporter.abort().catch(() => undefined);
        clearCheckpoint(this.checkpoint.deviceKey);
        this.checkpoint = null;
        this.exporter = null;
        this.publish({ ...this.snapshot, status: "failed", error, failure: "write" });
      }
    } finally {
      this.running = false;
      this.activeStartedAt = null;
      this.stopEtaTimer();
    }
  }

  private stopActiveClock(checkpoint: LogExportCheckpoint): LogExportCheckpoint {
    if (this.activeStartedAt === null) return checkpoint;
    const activeElapsedMs = checkpoint.activeElapsedMs + Math.max(0, Date.now() - this.activeStartedAt);
    this.activeStartedAt = null;
    return { ...checkpoint, activeElapsedMs };
  }

  private currentControl(): Control {
    return this.control;
  }

  private async cancelCommittedTask(): Promise<void> {
    if (!this.checkpoint) return;
    const exporter = this.exporter ?? createExporter(this.checkpoint);
    await exporter.abort().catch(() => undefined);
    clearCheckpoint(this.checkpoint.deviceKey);
    this.checkpoint = null;
    this.exporter = null;
    this.publish(idleSnapshot);
  }

  private publishFromCheckpoint(
    checkpoint: LogExportCheckpoint,
    status: LogExportTaskStatus,
    error: unknown = null,
  ): void {
    this.publish({
      status,
      deviceKey: checkpoint.deviceKey,
      filePath: checkpoint.filePath,
      format: checkpoint.format,
      scanned: checkpoint.scanned,
      matched: checkpoint.matched,
      total: checkpoint.total,
      etaSeconds: estimateLogExportRemainingSeconds(
        checkpoint.scanned,
        checkpoint.total,
        checkpoint.activeElapsedMs,
      ),
      error,
      failure: "none",
    });
  }

  private publish(snapshot: LogExportTaskSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener(snapshot);
  }

  private startEtaTimer(): void {
    this.stopEtaTimer();
    this.etaTimer = setInterval(() => {
      if (this.snapshot.status !== "running" || this.snapshot.etaSeconds === null) return;
      this.publish({ ...this.snapshot, etaSeconds: Math.max(0, this.snapshot.etaSeconds - 1) });
    }, 1_000);
  }

  private stopEtaTimer(): void {
    if (this.etaTimer === null) return;
    clearInterval(this.etaTimer);
    this.etaTimer = null;
  }
}

export const logExportTask = new LogExportTaskManager();

function exportContext(profile: DeviceProfile): LogExportContext {
  return {
    deviceAlias: profile.alias,
    productNumber: profile.productNumber,
    advertisedName: profile.advertisedName,
    profileId: profile.profileId,
    transport: profile.transport,
    address: profile.address,
    firmware: profile.firmware,
    protocolVersion: profile.protocolVersion,
  };
}

function createExporter(checkpoint: LogExportCheckpoint): StreamingLogExporter {
  return checkpoint.format === "xlsx"
    ? new LogXlsxExporter(checkpoint.filePath, checkpoint.context)
    : new LogTextExporter(checkpoint.filePath, checkpoint.format, checkpoint.context);
}

function storageKey(deviceKey: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(deviceKey)}`;
}

function saveCheckpoint(checkpoint: LogExportCheckpoint): void {
  wx.setStorageSync(storageKey(checkpoint.deviceKey), {
    ...checkpoint,
    ...(checkpoint.context.profileId === 3 ? { recordOrder: "newest-first" } : {}),
  });
}

function loadCheckpoint(deviceKey: string): LogExportCheckpoint | null {
  const value: unknown = wx.getStorageSync(storageKey(deviceKey));
  if (isCheckpoint(value) && value.deviceKey === deviceKey) return value;
  if (value) clearCheckpoint(deviceKey);
  return null;
}

function clearCheckpoint(deviceKey: string): void {
  wx.removeStorageSync(storageKey(deviceKey));
}

function isNonResumableHistoryCursorError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /日志分页位置已被设备保留策略移除|日志日期内容已变化/i.test(text);
}

function isCheckpoint(value: unknown): value is LogExportCheckpoint {
  if (!value || typeof value !== "object") return false;
  const checkpoint = value as Partial<LogExportCheckpoint>;
  return (
    checkpoint.version === 1 &&
    typeof checkpoint.deviceKey === "string" &&
    typeof checkpoint.filePath === "string" && checkpoint.filePath.length > 0 &&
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
    isContext(checkpoint.context) &&
    (checkpoint.context.profileId !== 3 || checkpoint.recordOrder === "newest-first") &&
    ["running", "paused", "interrupted"].includes(checkpoint.status ?? "")
  );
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
    (context.transport === null || context.transport === "bluetooth" || context.transport === "wifi") &&
    typeof context.address === "string" &&
    typeof context.firmware === "string" &&
    typeof context.protocolVersion === "string"
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
