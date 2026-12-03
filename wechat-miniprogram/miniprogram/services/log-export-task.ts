/** Runs one file export and persists its last fully committed device batch. */

import { allocateHistoryRequestId } from "./history-page";
import {
  LogTextExporter,
  LogXlsxExporter,
  logExportFilePath,
  type LogExportContext,
  type LogExportFormat,
  type StreamingLogExporter,
} from "./log-xlsx-export";
import type { DeviceProfile, HistoryCursor, HistoryFilters } from "./types";
import { historicalLogToMachineLog } from "../state/app-store";
import { createBleHistoryExport } from "../transports/ble-transport";
import { createWifiHistoryExport } from "../transports/wifi-transport";
import { FrameType } from "../protocol/cpr-protocol";
import { HistoryExportRejectedError } from "../protocol/history-export";
import { newSnapshotToken, type WirelessHistoryExport } from "../transports/history-export-transport";
import { estimateLogExportRemainingSeconds, logExportDeviceKey } from "./log-export-progress";

/** Visible phases of a file export, including reopening the local file on resume. */
export type LogExportTaskStatus =
  | "idle"
  | "preparing"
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
  /** Whether the task can complete using its local files alone. */
  readComplete: boolean;
  etaSeconds: number | null;
  error: unknown;
  failure: "none" | "no-records" | "history-changed";
}

/** Durable position of the last complete batch appended to an export file. */
interface LogExportCheckpoint {
  /** Version of the checkpoint format using a firmware snapshot. */
  version: 2;
  /** Accepted snapshot identity, or null before the device opens it. */
  snapshotToken: number | null;
  /** Stable export key for the device. */
  deviceKey: string;
  /** Destination file owned by this export. */
  filePath: string;
  /** Selected output encoding. */
  format: LogExportFormat;
  /** Cursor of the first record following the last committed batch. */
  cursor: HistoryCursor | null;
  /** Safe file length after the last committed write. */
  committedBytes: number;
  /** Whether the matching range in the device snapshot has been scanned. */
  readComplete: boolean;
  /** Total records scanned in committed batches. */
  scanned: number;
  /** Total matching records written in committed batches. */
  matched: number;
  /** Estimated total number of records to read. */
  total: number;
  /** Accumulated export time outside of pauses and interruptions. */
  activeElapsedMs: number;
  /** User-selected history filters. */
  filters: HistoryFilters;
  /** Metadata to include in each exported row. */
  context: LogExportContext;
  /** Last saved task state. */
  status: "running" | "paused" | "interrupted";
}

type Listener = (snapshot: LogExportTaskSnapshot) => void;
/** User action or lifecycle change observed by the export loop. */
type Control = "run" | "pause" | "cancel" | "interrupt";

/** Stable key prefix so obsolete schemas can be discarded on lookup. */
const STORAGE_PREFIX = "tsyd-smartlink.log-export.v1:";
const idleSnapshot: LogExportTaskSnapshot = {
  status: "idle",
  deviceKey: null,
  filePath: "",
  format: null,
  scanned: 0,
  matched: 0,
  total: 0,
  readComplete: false,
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
  /** Excludes simultaneous start or resume while its file is being opened. */
  private preparing = false;
  /** Bound wireless reader, used to interrupt a pending batch directly. */
  private history: WirelessHistoryExport | null = null;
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

  /**
   * Checks whether a page query can open a temporary snapshot for this device.
   * @param profile Device whose history is being queried.
   * @returns Whether the device has no file export that still needs its snapshot.
   * @throws If WeChat cannot read the saved export state.
   */
  canOpenHistorySnapshot(profile: DeviceProfile): boolean {
    if (this.preparing) return false;
    const deviceKey = logExportDeviceKey(profile);
    const checkpoint = this.checkpoint?.deviceKey === deviceKey ? this.checkpoint : loadCheckpoint(deviceKey);
    return checkpoint === null || checkpoint.readComplete;
  }

  restore(profile: DeviceProfile): LogExportTaskSnapshot {
    const deviceKey = logExportDeviceKey(profile);
    if (this.checkpoint?.deviceKey === deviceKey) return this.snapshot;
    if (this.checkpoint || this.preparing) return this.snapshot;
    const checkpoint = loadCheckpoint(deviceKey);
    if (!checkpoint) return this.snapshot;
    this.checkpoint = checkpoint.status === "running"
      ? { ...checkpoint, status: "interrupted" }
      : checkpoint;
    this.publishFromCheckpoint(this.checkpoint, this.checkpoint.status);
    return this.snapshot;
  }

  async start(
    profile: DeviceProfile,
    filters: HistoryFilters,
    format: LogExportFormat,
    total: number,
  ): Promise<void> {
    if (this.checkpoint || this.running || this.preparing) throw new Error("已有日志导出任务");
    const context = exportContext(profile);
    const checkpoint: LogExportCheckpoint = {
      version: 2,
      snapshotToken: null,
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
    this.preparing = true;
    try {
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
    } finally {
      this.preparing = false;
    }
    await this.run(profile);
  }

  pause(): void {
    if (!this.running || !this.checkpoint || this.currentControl() !== "run" || this.snapshot.status !== "running") return;
    this.control = "pause";
    this.history?.interrupt(new Error("已暂停日志导出"));
    this.publish({ ...this.snapshot, status: "pausing" });
  }

  /**
   * Reopens the saved file and continues from the last committed batch.
   * @param profile Connected device. May be omitted if only local file generation remains.
   * @returns A promise fulfilled when the resumed attempt stops.
   */
  async resume(profile?: DeviceProfile): Promise<void> {
    if (this.running || this.preparing || this.snapshot.status === "finished") return;
    if (profile) this.restore(profile);
    const checkpoint = this.checkpoint;
    if (!checkpoint || (profile ? checkpoint.deviceKey !== logExportDeviceKey(profile) : !checkpoint.readComplete)) return;
    if (!this.exporter) {
      const exporter = createExporter(checkpoint);
      this.preparing = true;
      this.publishFromCheckpoint(checkpoint, "preparing");
      try {
        await exporter.resume(checkpoint.committedBytes, checkpoint.readComplete);
        this.exporter = exporter;
      } catch (error) {
        this.publishFromCheckpoint(checkpoint, checkpoint.status, error);
        return;
      } finally {
        this.preparing = false;
      }
    }
    await this.run(profile);
  }

  async cancel(): Promise<void> {
    if (!this.checkpoint || this.preparing || this.snapshot.status === "finished") return;
    if (this.running) {
      if (this.currentControl() === "cancel") return;
      this.control = "cancel";
      this.history?.interrupt(new Error("已取消日志导出"));
      this.publish({ ...this.snapshot, status: "canceling" });
      return;
    }
    this.preparing = true;
    this.publishFromCheckpoint(this.checkpoint, "canceling");
    try {
      await this.cancelCommittedTask();
    } finally {
      this.preparing = false;
    }
  }

  acknowledgeFinished(): void {
    if (this.snapshot.status !== "finished" && this.snapshot.status !== "failed") return;
    if (this.snapshot.status === "finished" && this.checkpoint) {
      try {
        clearCheckpoint(this.checkpoint.deviceKey);
        this.checkpoint = null;
      } catch (error) {
        this.publish({ ...this.snapshot, error });
        return;
      }
    }
    this.publish(idleSnapshot);
  }

  /**
   * Drives an open file from its persisted cursor to completion or interruption.
   * @param profile Connected device holding the export snapshot, if device reads remain.
   * @returns A promise fulfilled after the task publishes its resulting state.
   */
  private async run(profile?: DeviceProfile): Promise<void> {
    if (!this.checkpoint || !this.exporter || this.running) return;
    this.running = true;
    this.control = "run";
    this.activeStartedAt = Date.now();
    this.startEtaTimer();
    let stage: "opening" | "reading" | "writing" | "finishing" = "reading";
    const requestId = allocateHistoryRequestId();
    const backgroundError = new Error("小程序进入后台，重新打开后可继续导出");
    /** Pauses incoming reads when WeChat backgrounds this mini program. */
    const onHide = () => {
      if (this.currentControl() !== "run" || stage === "finishing") return;
      this.control = "interrupt";
      this.history?.interrupt(backgroundError);
    };
    wx.onAppHide(onHide);

    try {
      stage = "writing";
      const running: LogExportCheckpoint = { ...this.checkpoint, status: "running" };
      saveCheckpoint(running);
      this.checkpoint = running;
      this.publishFromCheckpoint(this.checkpoint, "running");
      stage = "reading";

      if (!this.checkpoint.readComplete && this.currentControl() === "run") {
        if (!profile) throw new Error("请重新连接设备后继续导出");
        const token = this.checkpoint.snapshotToken ?? await newSnapshotToken();
        if (await this.stopControlledTask(backgroundError)) return;
        this.history = profile.transport === "bluetooth"
          ? createBleHistoryExport(profile.address)
          : createWifiHistoryExport(profile.address);
        stage = "opening";
        await this.history.open(token, this.checkpoint.snapshotToken !== null);
        stage = "writing";
        const opened = { ...this.checkpoint, snapshotToken: token };
        saveCheckpoint(opened);
        this.checkpoint = opened;
      }

      while (this.history && this.checkpoint && !this.checkpoint.readComplete && this.currentControl() === "run") {
        stage = "reading";
        const committed = this.checkpoint;
        const result = await this.history.readPage({
          requestId,
          cursor: committed.cursor,
          filters: committed.filters,
        }, (received) => {
          if (this.currentControl() !== "run") return;
          this.publish({ ...this.snapshot, scanned: committed.scanned + received });
        });

        if (this.currentControl() !== "run") break;

        stage = "writing";
        const logs = result.records.map(historicalLogToMachineLog);
        await this.exporter.appendLogs(logs);
        const next: LogExportCheckpoint = {
          ...this.stopActiveClock(committed),
          cursor: result.nextCursor,
          committedBytes: this.exporter.committedBytes,
          readComplete: result.nextCursor === null,
          scanned: committed.scanned + result.scannedRecords,
          matched: committed.matched + logs.length,
          status: "running",
        };
        // Publish the new cursor only after the file and its checkpoint are durable.
        saveCheckpoint(next);
        this.checkpoint = next;
        this.activeStartedAt = Date.now();
        if (this.currentControl() === "run") this.publishFromCheckpoint(this.checkpoint, "running");
      }

      if (await this.stopControlledTask(backgroundError) || !this.checkpoint) return;

      this.activeStartedAt = null;
      stage = "finishing";
      if (this.checkpoint.matched === 0) {
        clearCheckpoint(this.checkpoint.deviceKey);
        await this.exporter.abort();
        this.checkpoint = null;
        this.exporter = null;
        this.publish({ ...this.snapshot, status: "failed", failure: "no-records" });
        return;
      }

      this.publishFromCheckpoint(this.checkpoint, "finishing");
      const filePath = await this.exporter.finish();
      if (this.currentControl() === "cancel") {
        await this.cancelCommittedTask();
        return;
      }
      const finished = this.checkpoint;
      let cleanupError: unknown = null;
      try {
        clearCheckpoint(finished.deviceKey);
        this.checkpoint = null;
      } catch (error) {
        // The workbook already exists. Keep the checkpoint solely to retry its cleanup.
        cleanupError = error;
      }
      this.exporter = null;
      this.publish({
        ...this.snapshot,
        status: "finished",
        filePath,
        format: finished.format,
        scanned: finished.scanned,
        matched: finished.matched,
        etaSeconds: 0,
        error: cleanupError,
      });
      return;
    } catch (error) {
      if (!this.checkpoint) return;
      if ((stage === "opening" || stage === "reading" || this.currentControl() === "cancel") &&
          await this.stopControlledTask(backgroundError)) return;
      this.checkpoint = this.stopActiveClock(this.checkpoint);
      // A read can fail because only the connection binding was lost. A resume
      // OPEN must confirm expiration before discarding the committed export.
      const expired = (stage === "opening" && this.checkpoint.snapshotToken !== null &&
        error instanceof HistoryExportRejectedError && error.status === 1 &&
        error.requestOpcode === FrameType.HistoryExportOpen) ||
        (stage === "reading" && isNonResumableHistoryCursorError(error));
      if (expired) {
        const exporter = this.exporter;
        try {
          clearCheckpoint(this.checkpoint.deviceKey);
        } catch (cleanupError) {
          this.retainCheckpoint(this.checkpoint, "interrupted", cleanupError);
          return;
        }
        if (exporter) await exporter.abort().catch(() => undefined);
        this.checkpoint = null;
        this.exporter = null;
        this.publish({ ...this.snapshot, status: "failed", error, failure: "history-changed" });
      } else {
        this.retainCheckpoint(this.checkpoint, "interrupted", error);
      }
    } finally {
      wx.offAppHide(onHide);
      const history = this.history;
      if (history) void history.close().catch(() => history.close()).catch(() => undefined);
      this.history = null;
      this.running = false;
      this.activeStartedAt = null;
      this.stopEtaTimer();
    }
  }

  /**
   * Finishes a pending pause, cancellation, or app interruption at the last committed cursor.
   * @param backgroundError Explanation to display when WeChat paused the program.
   * @returns Whether the requested action stopped this run.
   */
  private async stopControlledTask(backgroundError: Error): Promise<boolean> {
    const action = this.currentControl();
    if (action === "run" || !this.checkpoint) return false;
    if (action === "cancel") await this.cancelCommittedTask();
    else this.retainCheckpoint(
      this.stopActiveClock(this.checkpoint),
      action === "pause" ? "paused" : "interrupted",
      action === "interrupt" ? backgroundError : null,
    );
    return true;
  }

  /**
   * Keeps the committed cursor and forces a file reopen and truncation at the next resume.
   * @param checkpoint Last successfully committed file position and cursor.
   * @param status Resumable task state to save and display.
   * @param error Underlying error, when the task did not pause at the user's request.
   */
  private retainCheckpoint(checkpoint: LogExportCheckpoint, status: "paused" | "interrupted", error: unknown): void {
    this.exporter = null;
    this.checkpoint = { ...checkpoint, status };
    try {
      saveCheckpoint(this.checkpoint);
    } catch (checkpointError) {
      // The previous durable checkpoint still allows a retry from the last committed byte.
      error = checkpointError;
    }
    this.publishFromCheckpoint(this.checkpoint, status, error);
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
    const checkpoint = this.checkpoint;
    if (!checkpoint) return;
    try {
      clearCheckpoint(checkpoint.deviceKey);
    } catch (error) {
      this.retainCheckpoint(this.stopActiveClock(checkpoint), "interrupted", error);
      return;
    }
    const exporter = this.exporter ?? createExporter(checkpoint);
    await exporter.abort().catch(() => undefined);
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
      readComplete: checkpoint.readComplete,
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
  wx.setStorageSync(storageKey(checkpoint.deviceKey), checkpoint);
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

/**
 * Identifies a changed or removed directory position for the saved cursor.
 * @param error Error from reading the export at the saved cursor.
 * @returns Whether the client confirmed that the cursor cannot be used.
 */
function isNonResumableHistoryCursorError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /日志分页位置已被设备保留策略移除|日志日期内容已变化/i.test(text);
}

function isCheckpoint(value: unknown): value is LogExportCheckpoint {
  if (!value || typeof value !== "object") return false;
  const checkpoint = value as Partial<LogExportCheckpoint>;
  return (
    checkpoint.version === 2 &&
    (checkpoint.snapshotToken === null || (
      isNonNegativeInteger(checkpoint.snapshotToken) && checkpoint.snapshotToken > 0 && checkpoint.snapshotToken <= 0xffffffff
    )) &&
    typeof checkpoint.deviceKey === "string" &&
    typeof checkpoint.filePath === "string" && checkpoint.filePath.length > 0 &&
    ["csv", "txt", "xlsx"].includes(checkpoint.format ?? "") &&
    isCursor(checkpoint.cursor) &&
    isNonNegativeInteger(checkpoint.committedBytes) &&
    typeof checkpoint.readComplete === "boolean" &&
    (!checkpoint.readComplete || checkpoint.cursor === null) &&
    isNonNegativeInteger(checkpoint.scanned) &&
    isNonNegativeInteger(checkpoint.matched) &&
    checkpoint.matched <= checkpoint.scanned &&
    (checkpoint.snapshotToken !== null || (!checkpoint.readComplete && checkpoint.cursor === null && checkpoint.scanned === 0)) &&
    isNonNegativeInteger(checkpoint.total) &&
    isNonNegativeInteger(checkpoint.activeElapsedMs) &&
    isFilters(checkpoint.filters) &&
    isContext(checkpoint.context) &&
    ["running", "paused", "interrupted"].includes(checkpoint.status ?? "")
  );
}

function isCursor(value: unknown): value is HistoryCursor | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const cursor = value as Partial<HistoryCursor>;
  return isNonNegativeInteger(cursor.dayIndex) && cursor.dayIndex <= 0xffff &&
    isNonNegativeInteger(cursor.recordOffset) && cursor.recordOffset <= 0xffffffff &&
    [cursor.dateYyyymmdd, cursor.beforeDateYyyymmdd, cursor.snapshotRecordCount].every((value) =>
      value == null || (isNonNegativeInteger(value) && value <= 0xffffffff));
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
