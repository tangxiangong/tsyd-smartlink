import { batch, cleanup, computed, effect, signal, untracked, type Accessor } from "nsh";
import { SmartLink } from "tsyd-smartlink/native";
import { loadBleHistoryPage, loadBleLogStorage } from "./lib/ble-client";
import { localizeCprLog } from "./lib/cpr-log-i18n";
import { recognizedDeviceModelName } from "./lib/device-identification";
import type { DeviceProfile, LogStorageStatus } from "./lib/device-kernel/types";
import {
  countMatchingHistoryRecords, historicalLogToMachineLog, historyCountSource, historyFiltersActive,
  historyPageStart, loadMatchingHistoryPage, historyTotalPages, HISTORY_PAGE_SIZE, HISTORY_EXPORT_BATCH_SIZE,
} from "./lib/historical-logs";
import type { Locale, LocalizedText } from "./lib/i18n";
import {
  estimateLogExportRemainingSeconds, logExportDeviceKey, type LogExportCheckpoint,
} from "./lib/log-export-checkpoint";
import { logError, logRuntime } from "./lib/runtime-log";
import { loadSerialHistoryPage, loadSerialLogStorage } from "./lib/serial-client";
import {
  abortMachineLogExport, appendMachineLogExport, finishMachineLogExport, recordUiErrorDiagnosticEvent,
  startMachineLogExport, truncateMachineLogExport, type ExportPhase, type LogExportFileOwnership, type LogExportFormat,
} from "./lib/commands";
import type { HistoricalLogRecord, HistoryCursor, HistoryFilters, LogStorageInfo, MachineLog } from "./lib/types";
import { preservedLogExportPath, rawErrorText, userFacingErrorText } from "./lib/user-facing-error";
import { loadWifiHistoryPage, loadWifiLogStorage } from "./lib/wifi-client";
import { exportContext, type Checkpoints } from "./checkpoints";

export const historyPageSize = HISTORY_PAGE_SIZE;
const batchSize = HISTORY_EXPORT_BATCH_SIZE;
let nextRequestId = 1;
const unfiltered: HistoryFilters = { startDate: "", endDate: "", level: "all" };

type HistoryOptions = {
  profile: Accessor<DeviceProfile>;
  active: Accessor<boolean>;
  connected: Accessor<boolean>;
  locale: Accessor<Locale>;
  checkpoints: Checkpoints;
  initialStorage: Accessor<LogStorageInfo | null>;
  initialStorageStatus: Accessor<LogStorageStatus>;
};

/** 管理同一设备的查询和导出。两个入口使用同一请求序号，供设备判定过期请求。 */
export function createLogController(options: HistoryOptions) {
  const filters = signal<HistoryFilters>(unfiltered);
  const logs = signal<MachineLog[]>([]);
  const page = signal(1);
  const requestedPage = signal(1);
  const loading = signal(false);
  const counting = signal(false);
  const queryError = signal("");
  const nextCursor = signal<HistoryCursor | null>(null);
  const storageOverride = signal<LogStorageInfo | null>(null);
  const storageStatusOverride = signal<LogStorageStatus | null>(null);
  const storage = computed(() => storageOverride() ?? options.initialStorage());
  const storageStatus = computed(() => storageStatusOverride() ?? options.initialStorageStatus());
  const storageError = signal("");
  const filteredCount = signal<number | null>(null);
  const count = computed(() => historyFiltersActive(filters()) ? filteredCount() : storage()?.totalRecords ?? null);
  const pages = computed(() => historyTotalPages(count()));
  let queryGeneration = 0;
  let storageGeneration = 0;
  let cursors: Array<HistoryCursor | null> = [null];

  const exportState = createExport(options, readExportChunk, filters, storage);

  async function readLogChunk(
    selected: HistoryFilters,
    cursor: HistoryCursor | null,
    size: number,
    locale: Locale,
    countOnly = false,
    skipRecords = 0,
    onRecord?: (log: MachineLog) => void,
  ) {
    const profile = options.profile();
    const request = nextRequestId++;
    /** 将设备记录转换成当前查询语言下的展示行。
     * @param record 已校验的设备记录。
     * @returns 带日期、模块及事件说明的日志行。
     */
    function displayRecord(record: HistoricalLogRecord) {
      const log = historicalLogToMachineLog(record, profile.profileId);
      return profile.profileId === 1 ? localizeCprLog(log, locale) : log;
    }
    const args = [profile.address, request, cursor, selected, size, batchSize, countOnly, skipRecords] as const;
    const result = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(...args, onRecord && (record => onRecord(displayRecord(record))))
      : await (profile.transport === "serial" ? loadSerialHistoryPage : loadWifiHistoryPage)(...args);
    const logs = result.records.map(displayRecord);
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords, countedRecords: result.countedRecords };
  }

  function readExportChunk(selected: HistoryFilters, cursor: HistoryCursor | null, locale: Locale) {
    queryGeneration += 1;
    loading.set(false);
    counting.set(false);
    queryError.set("");
    return readLogChunk(selected, cursor, batchSize, locale);
  }

  function readStorage() {
    const profile = options.profile();
    const load = profile.transport === "bluetooth" ? loadBleLogStorage
      : profile.transport === "serial" ? loadSerialLogStorage : loadWifiLogStorage;
    return load(profile.address);
  }

  async function refreshStorage() {
    if (!options.connected()) return;
    const generation = ++storageGeneration;
    storageStatusOverride.set("loading");
    storageError.set("");
    try {
      const info = await readStorage();
      if (generation !== storageGeneration) return;
      storageOverride.set(info);
      storageStatusOverride.set("ready");
    } catch (error) {
      if (generation !== storageGeneration) return;
      void recordUiErrorDiagnosticEvent("logStorage", error);
      storageError.set(userFacingErrorText(options.locale(), error, "logStorage"));
      storageStatusOverride.set("failed");
    }
  }

  async function query(request: "reset" | number) {
    if (!options.connected() || exportState.locked()) return;
    const refresh = request === "reset";
    const target = refresh ? 1 : Math.max(1, Math.min(request, pages() ?? request));
    const selected = filters();
    const locale = options.locale();
    const generation = ++queryGeneration;
    batch(() => {
      requestedPage.set(target);
      loading.set(true);
      counting.set(false);
      queryError.set("");
      if (refresh) {
        cursors = [null];
        logs.set([]);
        nextCursor.set(null);
        page.set(1);
        filteredCount.set(null);
      }
    });
    const source = historyCountSource(selected, options.profile().profileId);
    const load = (cursor: HistoryCursor | null, size: number, onlyCount = false, skip = 0, onRecord?: (log: MachineLog) => void) => {
      if (queryGeneration !== generation) throw new Error("History query superseded");
      return readLogChunk(selected, cursor, size, locale, onlyCount, skip, onRecord);
    };

    try {
      let cursor = cursors[target - 1];
      let skip = 0;
      // 日桶支持跳过计数。其它过滤条件沿已有游标向后查找页面。
      if (cursor === undefined && source === "days") {
        const start = historyPageStart(cursors, target - 1, historyPageSize);
        cursor = start.cursor;
        skip = start.skipRecords;
      } else if (cursor === undefined) {
        let index = cursors.length - 1;
        let boundary = cursors[index] ?? null;
        while (index < target - 1 && (index === 0 || boundary !== null)) {
          boundary = (await loadMatchingHistoryPage(boundary, historyPageSize, load)).nextCursor;
          if (generation !== queryGeneration) return;
          cursors[++index] = boundary;
        }
        cursor = cursors[target - 1];
      }
      if (cursor === undefined || (target > 1 && cursor === null && skip === 0)) throw new Error("History page cursor unavailable");
      const result = await loadMatchingHistoryPage(cursor, historyPageSize, (next, size) => {
        const firstSkip = skip;
        skip = 0;
        if (refresh && !historyFiltersActive(selected) && options.profile().transport === "bluetooth") {
          // 日期目录只读一次；整页完成后再发布下一页的游标。
          return load(next, size, false, firstSkip, log => {
            if (generation === queryGeneration) logs.update(current => [...current, log]);
          });
        }
        return load(next, size, false, firstSkip);
      });
      if (generation !== queryGeneration) return;
      cursors[target] = result.nextCursor;
      batch(() => {
        logs.set(result.logs);
        nextCursor.set(result.nextCursor);
        page.set(target);
        loading.set(false);
      });
      if (refresh && historyFiltersActive(selected)) {
        counting.set(true);
        let matching: number;
        if (source === "modules") {
          matching = (await readStorage()).moduleRecords[selected.moduleId! - 1];
          if (!Number.isInteger(matching) || matching < 0) throw new Error("日志模块统计无效");
        } else {
          matching = await countMatchingHistoryRecords(
            cursor => load(cursor, batchSize, source === "days"), source === "days" ? undefined : result,
          );
        }
        if (generation === queryGeneration) filteredCount.set(matching);
      }
    } catch (error) {
      if (generation !== queryGeneration) return;
      void recordUiErrorDiagnosticEvent("logHistory", error);
      queryError.set(userFacingErrorText(locale, error, "logHistory"));
    } finally {
      if (generation === queryGeneration) {
        loading.set(false);
        counting.set(false);
      }
    }
  }

  async function refresh() {
    const generation = queryGeneration;
    await refreshStorage();
    if (generation === queryGeneration) await query("reset");
  }

  /** 遥测归并保留 profile 引用；重新建连会创建新 profile，即使沿用同一地址也要重新查询。 */
  const activeProfile = computed(() => options.active() && options.connected() ? options.profile() : null);
  effect(() => {
    const profile = activeProfile();
    if (!profile) {
      queryGeneration += 1;
      loading.set(false);
      counting.set(false);
      return;
    }
    if (profile.profileId !== 1) void untracked(refreshStorage);
  });
  /** 仅连续编辑筛选时防抖，进入设备日志页时立即查询。 */
  let previousProfile: DeviceProfile | null = null;
  effect(() => {
    const active = activeProfile();
    const entering = active !== previousProfile;
    previousProfile = active;
    filters();
    options.locale();
    if (!active || exportState.locked()) return;
    queryGeneration += 1;
    if (entering) {
      void untracked(() => query("reset"));
      return;
    }
    const timer = setTimeout(() => void query("reset"), 250);
    return () => clearTimeout(timer);
  });
  cleanup(() => { queryGeneration += 1; storageGeneration += 1; });

  return {
    filters, clearFilters: () => filters.set(unfiltered), logs, page, requestedPage, pages, count, counting,
    nextCursor, loading, queryError, storage, storageStatus, storageError, refreshStorage, refresh, query,
    export: exportState,
  };
}

export type LogController = ReturnType<typeof createLogController>;

type Control = "run" | "pause" | "cancel";
type ExportLease = Awaited<ReturnType<Checkpoints["reserve"]>>;
function createExport(
  options: HistoryOptions,
  read: (filters: HistoryFilters, cursor: HistoryCursor | null, locale: Locale) => Promise<{ logs: MachineLog[]; nextCursor: HistoryCursor | null; scannedRecords: number }>,
  filters: Accessor<HistoryFilters>,
  storage: Accessor<LogStorageInfo | null>,
) {
  const saved = options.checkpoints.read(options.profile());
  const checkpoint = signal<LogExportCheckpoint | null>(saved && { ...saved, status: saved.status === "running" ? "interrupted" : saved.status });
  const phase = signal<ExportPhase | null>(checkpoint()?.status === "paused" ? "paused" : checkpoint() ? "interrupted" : null);
  const error = signal<LocalizedText | null>(null);
  const path = signal(saved?.path ?? "");
  const finished = signal(0);
  const busy = signal(false);
  const minimized = signal(false);
  const locked = computed(() => busy() || checkpoint() !== null);
  const eta = signal<number | null>(null);
  effect(() => {
    const state = checkpoint();
    const estimate = state ? estimateLogExportRemainingSeconds(state.scanned, state.total, state.activeElapsedMs) : null;
    eta.set(estimate);
    if (phase() !== "streaming" || estimate === null || estimate <= 0) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.max(0, estimate - Math.floor((Date.now() - started) / 1000));
      eta.set(seconds);
      if (seconds === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  });
  const percent = computed(() => {
    const state = checkpoint();
    if (phase() === "finished") return 100;
    return state && state.total > 0 ? Math.min(99, Math.round(state.scanned * 100 / state.total)) : null;
  });
  let control: Control = "run";
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(hideTimer));

  async function persist(value: LogExportCheckpoint) {
    await options.checkpoints.save(value);
    checkpoint.set(value);
  }
  const context = (value: LogExportCheckpoint) => ({ operationId: value.operationId, deviceId: value.deviceKey });

  async function clear(value: LogExportCheckpoint) {
    await options.checkpoints.clear(value.deviceKey);
    checkpoint.set(null);
  }

  function showCheckpoint(value: LogExportCheckpoint | null) {
    const status = value?.status === "paused" ? "paused" : "interrupted";
    checkpoint.set(value && { ...value, status });
    path.set(value?.path ?? "");
    phase.set(value ? status : null);
    error.set(null);
  }

  async function abort(value: LogExportCheckpoint) {
    // CSV/TXT 的完整内容已在目标文件内；XLSX 的取消只移除暂存数据。
    if (value.fileOwnership && (value.format === "xlsx" || !value.readComplete || value.matched === 0)) {
      await abortMachineLogExport(value.path, value.format, value.fileOwnership, context(value));
    }
    await clear(value);
    phase.set(null);
  }

  async function run(initial: LogExportCheckpoint, fresh = false) {
    let value: LogExportCheckpoint = { ...initial, status: "running", operationId: initial.operationId ?? crypto.randomUUID() };
    let lastTick = Date.now();
    control = "run";
    path.set(value.path);
    error.set(null);
    phase.set("streaming");
    clearTimeout(hideTimer);
    const elapsed = () => value.activeElapsedMs + (Date.now() - lastTick);
    logRuntime(initial.status === "running" ? "export.started" : "export.resumed", { format: value.format }, context(value));

    try {
      const fileOwnership = value.fileOwnership;
      if (!fileOwnership) throw new Error("Log export file ownership changed");
      if (!fresh) {
        // 上次退出可能发生在写入之后、断点保存之前。续读前回退至已提交的字节数。
        await persist(value);
        if (!value.readComplete) {
          await truncateMachineLogExport(value.path, value.format, value.committedBytes, fileOwnership, context(value));
        }
      }
      while (!value.readComplete && control === "run") {
        const page = await read(value.filters, value.cursor, value.locale);
        // 暂停或取消到达时保留上一个已写入并保存的游标。
        if (control !== "run") break;
        const committedBytes = page.logs.length === 0 ? value.committedBytes
          : await appendMachineLogExport(value.path, page.logs, value.locale, value.format, fileOwnership, value.context, context(value));
        value = {
          ...value, committedBytes, cursor: page.nextCursor, readComplete: page.nextCursor === null,
          matched: value.matched + page.logs.length, scanned: value.scanned + page.scannedRecords, activeElapsedMs: elapsed(),
        };
        lastTick = Date.now();
        // 文件写入成功后再更新断点，两者保持相同的记录数、字节数和游标。
        await persist(value);
      }
      const requested = requestedControl();
      if (requested === "cancel") {
        await abort(value);
      } else if (requested === "pause") {
        await persist({ ...value, activeElapsedMs: elapsed(), status: "paused" });
        phase.set("paused");
      } else if (value.matched === 0) {
        await abort(value);
        error.set({ key: "logs.exportNoRecords" });
      } else {
        phase.set("finishing");
        await finishMachineLogExport(value.path, value.matched, value.format, fileOwnership, context(value));
        // 文件已经完成。断点清理失败时保留文件，用户可再次清理断点。
        try {
          await clear(value);
        } catch (cause) {
          logError("export.checkpoint.failed", cause, context(value));
        }
        finished.set(value.matched);
        phase.set("finished");
        if (!checkpoint()) hideTimer = setTimeout(() => phase.set(null), 3200);
        logRuntime("export.succeeded", { format: value.format, records: value.matched }, context(value));
      }
    } catch (cause) {
      logError("export.failed", cause, context(value));
      const expired = /日志分页位置已被设备保留策略移除|日志日期内容已变化/i.test(rawErrorText(cause));
      const canceled = requestedControl() === "cancel";
      let failure = cause;
      if ((expired || canceled) && !preservedLogExportPath(cause)) {
        try {
          await abort(value);
          if (canceled) return;
        } catch (cleanupError) {
          logError("export.cleanup.failed", cleanupError, context(value));
          if (preservedLogExportPath(cleanupError)) failure = cleanupError;
        }
      }
      // 失败可能发生在一批数据写入之后、断点保存之前。保留已确认的游标和字节数。
      const committed = checkpoint();
      if (committed) checkpoint.set({ ...committed, status: "interrupted" });
      phase.set(committed ? "interrupted" : null);
      error.set(expired && !preservedLogExportPath(failure)
        ? { key: "logs.exportHistoryChanged" }
        : userFacingErrorText(options.locale(), failure, "logExport"));
    }
  }

  function requestedControl(): Control { return control; }

  async function start(format: LogExportFormat) {
    if (locked() || !options.connected()) return;
    busy.set(true);
    minimized.set(false);
    error.set(null);
    const profile = options.profile();
    const device = exportContext(profile);
    const deviceKey = logExportDeviceKey(device);
    const operationId = crypto.randomUUID();
    const diagnostics = { operationId, deviceId: deviceKey };
    const locale = options.locale();
    const selected = { ...filters() };
    let lease: ExportLease | undefined;
    let createdFile: { path: string; ownership: LogExportFileOwnership } | null = null;
    try {
      lease = await options.checkpoints.reserve(deviceKey);
      const current = options.checkpoints.readKey(deviceKey);
      if (current) {
        showCheckpoint(current);
        return;
      }
      const destination = await SmartLink.saveLogFile(defaultExportName(profile, format), format);
      if (!destination) return;
      if (!options.connected()) throw new Error("Device disconnected");
      await lease.claimPath(destination, format);
      if (!options.connected()) throw new Error("Device disconnected");
      path.set(destination);
      phase.set("preparing");
      const { committedBytes, fileOwnership } = await startMachineLogExport(destination, locale, format, diagnostics);
      createdFile = { path: destination, ownership: fileOwnership };
      const value: LogExportCheckpoint = {
        version: 1, deviceKey, operationId, path: destination, format, fileOwnership, cursor: null, committedBytes,
        readComplete: false, scanned: 0, matched: 0, total: storage()?.totalRecords ?? 0,
        activeElapsedMs: 0, filters: selected, locale, context: device, status: "running",
      };
      await persist(value);
      createdFile = null;
      await run(value, true);
    } catch (cause) {
      let failure = cause;
      if (createdFile) {
        try {
          await abortMachineLogExport(createdFile.path, format, createdFile.ownership, diagnostics);
        } catch (cleanupError) {
          logError("export.cleanup.failed", cleanupError, diagnostics);
          if (preservedLogExportPath(cleanupError)) failure = cleanupError;
        }
      }
      logError("export.failed", cause, diagnostics);
      phase.set(null);
      error.set(userFacingErrorText(locale, failure, "logExport"));
    } finally {
      lease?.release();
      busy.set(false);
    }
  }

  function pause() {
    if (!busy() || phase() !== "streaming") return;
    control = "pause";
    phase.set("pausing");
  }
  async function cancel() {
    const value = checkpoint();
    const previousPhase = phase();
    if (!value || previousPhase === "canceling" || previousPhase === "preparing" || previousPhase === "finishing") return;
    if (busy()) {
      control = "cancel";
      phase.set("canceling");
    } else {
      await useCheckpoint(value, "cancel");
    }
  }
  function resume() {
    const value = checkpoint();
    if (!busy() && value && (options.connected() || value.readComplete)) {
      void useCheckpoint(value, "resume");
    }
  }

  async function useCheckpoint(snapshot: LogExportCheckpoint, action: "resume" | "cancel") {
    const previousPhase = phase();
    busy.set(true);
    phase.set(action === "resume" ? "preparing" : "canceling");
    let lease: ExportLease | undefined;
    try {
      lease = await options.checkpoints.reserve(snapshot.deviceKey);
      const current = options.checkpoints.readKey(snapshot.deviceKey);
      // 其他连接可能已完成此任务；旧界面不能删除新任务的文件或断点。
      if (!current || current.operationId !== snapshot.operationId || current.path !== snapshot.path ||
          current.format !== snapshot.format) {
        showCheckpoint(current);
        return;
      }
      if (current.fileOwnership) await lease.claimPath(current.path, current.format);
      if (action === "resume") await run({ ...current, status: snapshot.status });
      else {
        await abort(current);
        error.set(null);
      }
    } catch (cause) {
      logError("export.failed", cause, context(snapshot));
      phase.set(previousPhase);
      error.set(userFacingErrorText(options.locale(), cause, "logExport"));
    } finally {
      lease?.release();
      busy.set(false);
    }
  }

  return { start, pause, cancel, resume, phase, error, path, finished, busy, locked, checkpoint, percent, eta, minimized };
}

function defaultExportName(profile: DeviceProfile, format: LogExportFormat): string {
  const number = profile.productNumber?.trim() || "未编号";
  const model = recognizedDeviceModelName(number, profile.profileId)
    ?? recognizedDeviceModelName(profile.advertisedName, profile.profileId) ?? "未知型号";
  const serial = number.toUpperCase().startsWith(model.toUpperCase())
    ? number.slice(model.length).replace(/^[-_\s]+/, "") || "未编号" : number;
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${model}_${serial}_${time}.${format}`.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-");
}
