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
  estimateLogExportRemainingSeconds, exportResumeTransportHint, logExportDeviceKey, type LogExportCheckpoint,
} from "./lib/log-export-checkpoint";
import { diagnosticInvoke, logError, logRuntime, type DiagnosticContext } from "./lib/runtime-log";
import { listen } from "./lib/runtime-host";
import { loadSerialHistoryPage, loadSerialLogStorage } from "./lib/serial-client";
import {
  abortMachineLogExport, appendMachineLogExport, finishMachineLogExport, recordUiErrorDiagnosticEvent,
  startMachineLogExport, truncateMachineLogExport, type ExportPhase, type LogExportFileOwnership, type LogExportFormat,
} from "./lib/commands";
import type { HistoricalLogRecord, HistoryCursor, HistoryFilters, HistoryPage, LogStorageInfo, MachineLog } from "./lib/types";
import { preservedLogExportPath, rawErrorText, userFacingErrorText } from "./lib/user-facing-error";
import { loadWifiHistoryPage, loadWifiLogStorage } from "./lib/wifi-client";
import { exportContext, type Checkpoints } from "./checkpoints";

export const historyPageSize = HISTORY_PAGE_SIZE;
const batchSize = HISTORY_EXPORT_BATCH_SIZE;
let nextRequestId = 1;
const unfiltered: HistoryFilters = { startDate: "", endDate: "", level: "all" };

/** 当前无线链路上正在使用的导出快照。 */
type WirelessExport = {
  /** 当前蓝牙或 Wi-Fi 会话。 */
  transport: "bluetooth" | "wifi";
  /** 当前外设标识或 TCP 端点。 */
  address: string;
  /** 保存在导出断点中的快照标识。 */
  token: number;
  /** 设备允许每批扫描的最大记录数。 */
  limit: number;
};

/** 将 `record` 按 `profileId` 和 `locale` 转换为界面及导出共用的日志行。 */
function displayHistoryRecord(record: HistoricalLogRecord, profileId: number, locale: Locale): MachineLog {
  const log = historicalLogToMachineLog(record, profileId);
  return profileId === 1 ? localizeCprLog(log, locale) : log;
}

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
  /** 等待页面请求完成后更新的容量统计，切换筛选时由最新请求接手。 */
  let storageRefreshPending = false;
  /** 连续修改筛选时，等待发出的第一页请求。 */
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let cursors: Array<HistoryCursor | null> = [null];
  /** 当前筛选和游标对应的第一页，刷新、重新进入或更改筛选后重读。 */
  let firstPage: Awaited<ReturnType<typeof loadMatchingHistoryPage>> | null = null;

  const exportState = createExport(options, readExportChunk, filters, storage);

  /** 按当前设备协议读取一页或统计日期目录。
   * @param selected 本次查询使用的筛选条件。
   * @param cursor 起始位置，空值表示从最新日志开始。
   * @param size 最多返回的匹配记录数。
   * @param locale 日志展示语言。
   * @param countOnly 是否仅统计日期目录。
   * @param skipRecords 从游标起跳过的记录数，仅用于可按目录定位的查询。
   * @param onProgress 串口导出时接收本批次已读取的条数。
   * @returns 日志行、下一游标及扫描和统计数量。
   * @throws 设备断开、查询过期、已有导出断点或响应无效时抛出读取错误。
   */
  async function readLogChunk(
    selected: HistoryFilters,
    cursor: HistoryCursor | null,
    size: number,
    locale: Locale,
    countOnly = false,
    skipRecords = 0,
    onProgress?: (received: number) => void,
  ) {
    const profile = options.profile();
    const request = nextRequestId++;
    const args = [profile.address, request, cursor, selected, size, batchSize, countOnly, skipRecords] as const;
    let result: HistoryPage;
    if (profile.transport === "serial") {
      result = await loadSerialHistoryPage(...args, onProgress);
    } else if (countOnly) {
      const loadDirectory = profile.transport === "bluetooth" ? loadBleHistoryPage : loadWifiHistoryPage;
      result = await loadDirectory(...args);
    } else {
      const generation = queryGeneration;
      /** 检查等待设备租约的查询是否仍可发送。设备或筛选变化时抛出错误。 */
      const ensureCurrent = () => {
        if (queryGeneration !== generation || options.profile() !== profile ||
            !options.active() || !options.connected() || exportState.locked()) {
          throw new Error("History query superseded");
        }
      };
      result = await options.checkpoints.readHistoryList(logExportDeviceKey(exportContext(profile)), ensureCurrent, () =>
        diagnosticInvoke<HistoryPage>("wireless_read_history_list_batch", {
          request: { transport: profile.transport, address: profile.address, requestId: request, cursor,
            filters: selected, pageSize: size, scanSize: batchSize, skipRecords },
        }));
    }
    const logs = result.records.map(record => displayHistoryRecord(record, profile.profileId, locale));
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords, countedRecords: result.countedRecords };
  }

  /** 读取一批已选日志。`wireless` 指定设备快照，串口使用现有分页读取。
   * @param value 当前断点及所选筛选和语言。
   * @param wireless 当前无线会话的快照和每批上限，串口为空。
   * @param context 关联这次导出操作的诊断信息。
   * @param onProgress 接收当前批次完整记录数的界面回调。
   * @returns 已筛选的完整批次、扫描数与下一游标。
   * @throws 设备读取失败、返回不完整或快照已失效。
   */
  async function readExportChunk(value: LogExportCheckpoint, wireless: WirelessExport | undefined, context: DiagnosticContext, onProgress: (received: number) => void) {
    queryGeneration += 1;
    loading.set(false);
    counting.set(false);
    queryError.set("");
    const profile = options.profile();
    if (!wireless) {
      if (profile.transport !== "serial") throw new Error("Device disconnected");
      return readLogChunk(value.filters, value.cursor, batchSize, value.locale, false, 0, onProgress);
    }
    const requestId = nextRequestId++;
    const stop = await listen<{ requestId: number; received: number }>("wireless-history-export-progress", ({ payload }) => {
      if (payload.requestId === requestId) onProgress(payload.received);
    });
    try {
      const result = await diagnosticInvoke<HistoryPage>("wireless_read_history_export", {
        request: { ...wireless, requestId, cursor: value.cursor, filters: value.filters },
      }, { ...context, transport: wireless.transport, requestId });
      return {
        logs: result.records.map(record => displayHistoryRecord(record, profile.profileId, value.locale)),
        nextCursor: result.nextCursor,
        scannedRecords: result.scannedRecords,
      };
    } finally {
      stop();
    }
  }

  function readStorage() {
    const profile = options.profile();
    const load = profile.transport === "bluetooth" ? loadBleLogStorage
      : profile.transport === "serial" ? loadSerialLogStorage : loadWifiLogStorage;
    return load(profile.address);
  }

  /** 刷新当前设备容量统计，返回该设备的统计结果；失败或设备已切换时返回空值。 */
  async function refreshStorage() {
    if (!options.connected()) return;
    const profile = options.profile();
    const generation = ++storageGeneration;
    storageStatusOverride.set("loading");
    storageError.set("");
    try {
      const info = await readStorage();
      if (options.profile() !== profile) return;
      if (generation !== storageGeneration) return info;
      storageOverride.set(info);
      storageStatusOverride.set("ready");
      return info;
    } catch (error) {
      if (generation !== storageGeneration || options.profile() !== profile) return;
      void recordUiErrorDiagnosticEvent("logStorage", error);
      storageError.set(userFacingErrorText(options.locale(), error, "logStorage"));
      storageStatusOverride.set("failed");
    }
  }

  /** 从指定页码或最新记录开始查询。updateStorage 指示显示页面后是否刷新存储统计。
   * 返回在读取及所需统计结束后完成的 Promise，读取失败时更新界面错误状态。
   */
  async function query(request: "reset" | number, updateStorage = false) {
    if (!options.connected() || exportState.locked()) return;
    clearTimeout(filterTimer);
    storageRefreshPending ||= updateStorage;
    const refresh = request === "reset" || (request === 1 && !firstPage);
    const target = request === "reset" ? 1 : Math.max(1, Math.min(request, pages() ?? request));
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
        firstPage = null;
        logs.set([]);
        nextCursor.set(null);
        page.set(1);
        filteredCount.set(null);
      }
    });
    const source = historyCountSource(selected, options.profile().profileId);
    const load = (cursor: HistoryCursor | null, size: number, onlyCount = false, skip = 0) => {
      if (queryGeneration !== generation) throw new Error("History query superseded");
      return readLogChunk(selected, cursor, size, locale, onlyCount, skip);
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
      const result = (target === 1 ? firstPage : null) ?? await loadMatchingHistoryPage(cursor, historyPageSize, (next, size) => {
        const firstSkip = skip;
        skip = 0;
        return load(next, size, false, firstSkip);
      });
      if (generation !== queryGeneration) return;
      if (target === 1) firstPage = result;
      cursors[target] = result.nextCursor;
      batch(() => {
        logs.set(result.logs);
        nextCursor.set(result.nextCursor);
        page.set(target);
        loading.set(false);
      });
      // 先发布第一页，再读容量；模块筛选可直接复用这次容量查询。
      const storageTask = storageRefreshPending ? refreshStorage() : undefined;
      storageRefreshPending = false;
      if (refresh && historyFiltersActive(selected)) {
        counting.set(true);
        let matching: number;
        if (!result.nextCursor) {
          matching = result.logs.length;
        } else if (source === "modules") {
          const info = await (storageTask ?? readStorage());
          if (generation !== queryGeneration) return;
          if (!info) throw new Error("日志模块统计读取失败");
          matching = info.moduleRecords[selected.moduleId! - 1];
          if (!Number.isInteger(matching) || matching < 0) throw new Error("日志模块统计无效");
        } else {
          matching = await countMatchingHistoryRecords(
            cursor => load(cursor, batchSize, source === "days"), source === "days" ? undefined : result,
          );
        }
        if (generation === queryGeneration) filteredCount.set(matching);
      }
      await storageTask;
    } catch (error) {
      if (generation !== queryGeneration) return;
      void recordUiErrorDiagnosticEvent("logHistory", error);
      queryError.set(userFacingErrorText(locale, error, "logHistory"));
    } finally {
      if (generation === queryGeneration) {
        if (storageRefreshPending) {
          storageRefreshPending = false;
          void refreshStorage();
        }
        loading.set(false);
        counting.set(false);
      }
    }
  }

  function refresh() {
    return query("reset", true);
  }

  /** 遥测归并保留 profile 引用；重新建连会创建新 profile，即使沿用同一地址也要重新查询。 */
  const activeProfile = computed(() => options.active() && options.connected() ? options.profile() : null);
  /** 仅连续编辑筛选时防抖，进入设备日志页时立即查询。 */
  let previousProfile: DeviceProfile | null = null;
  effect(() => {
    const active = activeProfile();
    const available = active && !exportState.locked() ? active : null;
    const entering = available !== previousProfile;
    previousProfile = available;
    filters();
    options.locale();
    queryGeneration += 1;
    if (!available) {
      storageRefreshPending = false;
      loading.set(false);
      counting.set(false);
      return;
    }
    if (entering) {
      void untracked(() => query("reset", true));
      return;
    }
    loading.set(true);
    filterTimer = setTimeout(() => void query("reset"), 250);
    return () => clearTimeout(filterTimer);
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
  read: (value: LogExportCheckpoint, wireless: WirelessExport | undefined, context: DiagnosticContext, onProgress: (received: number) => void) => Promise<{ logs: MachineLog[]; nextCursor: HistoryCursor | null; scannedRecords: number }>,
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
  /** 当前连接不能续读时，面板显示所需的连接方式并保留取消入口。 */
  const resumeTransportHint = computed(() => {
    const saved = checkpoint();
    return saved ? exportResumeTransportHint(saved, options.profile().transport) : null;
  });
  const eta = signal<number | null>(null);
  /** 当前批次已收到、还未更新持久断点的记录数。 */
  const received = signal(0);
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
  /** 当前断点及在途批次合计已读取的记录数，包含未命中筛选的记录。 */
  const scanned = computed(() => (checkpoint()?.scanned ?? 0) + received());
  const percent = computed(() => {
    const state = checkpoint();
    if (phase() === "finished") return 100;
    return state && state.total > 0 ? Math.min(99, Math.round(scanned() * 100 / state.total)) : null;
  });
  let control: Control = "run";
  /** 请求终止设备侧传输，并等待其释放会话。 */
  let closeWireless: (() => Promise<void>) | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(hideTimer));

  async function persist(value: LogExportCheckpoint) {
    await options.checkpoints.save(value);
    batch(() => {
      received.set(0);
      checkpoint.set(value);
    });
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
    const { transport, address } = options.profile();
    // 使用持锁后重读的断点进行判断。连接类型不符时不触碰文件或持久化状态。
    if (exportResumeTransportHint(initial, transport)) {
      showCheckpoint(initial);
      return;
    }
    let value: LogExportCheckpoint = { ...initial, status: "running", operationId: initial.operationId ?? crypto.randomUUID() };
    let wireless: WirelessExport | undefined;
    let expiredOnResume = false;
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
      if (!value.readComplete && requestedControl() === "run" && transport !== "serial") {
        const resume = value.wirelessSnapshotToken !== undefined;
        if (!resume && (value.scanned !== 0 || value.cursor !== null)) throw new Error("日志导出快照已失效，请重新导出");
        const token = value.wirelessSnapshotToken ?? (Number.parseInt(crypto.randomUUID().slice(0, 8), 16) || 1);
        const target = { transport, address, token };
        const diagnostic = { ...context(value), transport };
        // OPENED 丢失时设备也可能已绑定 token，退出时仍需向原链路发送 CLOSE。
        let closing: Promise<void> | undefined;
        closeWireless = () => closing ??= diagnosticInvoke<void>("wireless_close_history_export", { request: target }, diagnostic)
          .catch(cause => logError("export.close.failed", cause, diagnostic));
        const limit = await diagnosticInvoke<number>("wireless_open_history_export", {
          request: { ...target, resume, requestId: nextRequestId++ },
        }, diagnostic).catch(cause => {
          if (requestedControl() !== "run") return null;
          expiredOnResume = resume && /日志导出快照已失效/.test(rawErrorText(cause));
          throw cause;
        });
        if (limit !== null) {
          wireless = { ...target, limit };
          if (!resume) {
            value = { ...value, wirelessSnapshotToken: token };
            await persist(value);
          }
        }
      }
      while (!value.readComplete && control === "run") {
        const page = await read(value, wireless, context(value), count => {
          if (requestedControl() === "run") received.set(count);
        }).catch(cause => {
          if (requestedControl() === "run") throw cause;
          return null;
        });
        // 暂停或取消到达时保留上一个已写入并保存的游标。
        if (!page || requestedControl() !== "run") break;
        received.set(page.scannedRecords);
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
        value = { ...value, activeElapsedMs: elapsed(), status: "paused" };
        await persist(value);
        await closeWireless?.();
        if (requestedControl() === "cancel") await abort(value);
        else phase.set("paused");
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
      // READ 或目录查询可能只丢了连接绑定。恢复 OPEN 才能确认设备上的快照是否仍存在。
      const expired = expiredOnResume || /日志分页位置已被设备保留策略移除|日志日期内容已变化/.test(rawErrorText(cause));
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
    } finally {
      received.set(0);
      await closeWireless?.();
      closeWireless = undefined;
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
    void closeWireless?.();
  }
  async function cancel() {
    const value = checkpoint();
    const previousPhase = phase();
    if (!value || previousPhase === "canceling" || previousPhase === "preparing" || previousPhase === "finishing") return;
    if (busy()) {
      control = "cancel";
      phase.set("canceling");
      void closeWireless?.();
    } else {
      await useCheckpoint(value, "cancel");
    }
  }
  function resume() {
    const value = checkpoint();
    if (!busy() && value && !resumeTransportHint() && (options.connected() || value.readComplete)) {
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

  return { start, pause, cancel, resume, resumeTransportHint, phase, error, path, finished, busy, locked, checkpoint, scanned, percent, eta, minimized };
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
