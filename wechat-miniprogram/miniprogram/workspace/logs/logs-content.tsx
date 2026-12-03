import { usePageVisible } from "../../components/app-chrome/page-visibility";
import { INJECTION_LOG_CODES, injectionLogModule, injectionLogEvent } from "../../protocol/injection-log";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Picker, Text, View } from "@tarojs/components";
import { Button } from "../../components/app-button/app-button";
import Taro from "@tarojs/taro";
import { AppIcon } from "../../components/app-icon/app-icon";
import { IconLabel } from "../../components/icon-label/icon-label";
import { LogStorageBar } from "../../components/log-storage-bar/log-storage-bar";
import { LogRefreshButton } from "../../components/log-refresh-button/log-refresh-button";
import {
  countMatchingHistoryRecords,
  historyCountSource,
  historyPageStart,
  formatLogTimestamp,
  historyFiltersActive,
  historyTotalPages,
  loadMatchingHistoryPage,
  machineLogMatchesFilters,
  paginateLogs,
  paginationItems,
  type MatchingHistoryChunk,
} from "../../services/log-view";
import { getDeviceLogStorage } from "../../services/device-controller";
import { HistoryExportRejectedError } from "../../protocol/history-export";
import {
  SUPPORTED_CPR_LOG_CODES,
  logEventLabel,
  logModuleLabel,
} from "../../protocol/cpr-protocol";
import {
  SUPPORTED_INFUSION_STORED_LOG_CODES,
  infusionStoredLogEventName,
  infusionStoredLogModuleLabel,
} from "../../protocol/infusion-protocol";
import {
  allocateHistoryRequestId,
} from "../../services/history-page";
import {
  LogTextExporter,
  LogXlsxExporter,
  logExportFilePath,
  type LogExportFormat,
  type StreamingLogExporter,
} from "../../services/log-xlsx-export";
import {
  logExportTask,
} from "../../services/log-export-task";
import { rawErrorText, userFacingErrorText } from "../../services/user-facing-error";
import { loadBleHistoryPage } from "../../transports/ble-transport";
import { loadWifiHistoryPage } from "../../transports/wifi-transport";
import type {
  DeviceSession,
  HistoryCursor,
  HistoryFilters,
  LogLevel,
  LogStorageInfo,
  MachineLog,
} from "../../services/types";
import {
  getSessionLogs,
  historicalLogToMachineLog,
} from "../../state/app-store";
import "./logs.css";

type LevelFilter = LogLevel | "all";

/** Identity and first page of the current history query. */
type HistorySelection = {
  /** Connection session that supplied the page. */
  connectionId: number;
  /** Filter selection used to build the current cursor boundaries. */
  filters: HistoryFilters;
  /** First page from those same boundaries, if it loaded successfully. */
  firstPage: MatchingHistoryChunk | null;
};

const levelOptions: Array<{ value: LevelFilter; label: string }> = [
  { value: "all", label: "全部级别" },
  { value: "INFO", label: "信息" },
  { value: "WARN", label: "警告" },
  { value: "ERROR", label: "故障" },
  { value: "DEBUG", label: "调试" },
];

export function LogsContent({ session: storageSession, onScrollTarget }: {
  session: DeviceSession;
  onScrollTarget: (target: string) => void;
}) {
  const pageVisible = usePageVisible();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      historyGeneration.current += 1;
      onScrollTarget("");
    };
  }, [onScrollTarget]);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [module, setModule] = useState("all");
  const [event, setEvent] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [historyLogs, setHistoryLogs] = useState<MachineLog[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyQueryPage, setHistoryQueryPage] = useState(1);
  const [historyNextCursor, setHistoryNextCursor] = useState<HistoryCursor | null>(null);
  const [historyTotalPageCount, setHistoryTotalPageCount] = useState<number | null>(1);
  const [historyTotalRecordCount, setHistoryTotalRecordCount] = useState<number | null>(null);
  const [historyCountLoading, setHistoryCountLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [refreshingLogs, setRefreshingLogs] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [exportTask, setExportTask] = useState(logExportTask.getSnapshot());
  const historyPageRef = useRef(1);
  const historyNextCursorRef = useRef<HistoryCursor | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  /** Owns the current cursor timeline and its first-page cache. */
  const historySelection = useRef<HistorySelection | null>(null);
  /** Tracks the visible connection separately from filter edits. */
  const previousConnectionId = useRef<number | null>(null);
  const historyGeneration = useRef(0);

  const localLogs = useMemo(
    () => {
      if (!storageSession) return [];
      const logs = getSessionLogs(storageSession);
      return storageSession.profile.profileId === 3 ? logs
        : logs.sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`));
    },
    [storageSession],
  );
  const [storageError, setStorageError] = useState<string | null>(null);
  const historyProfile = storageSession?.profile ?? null;
  const historyConnectionId = storageSession?.connectionId ?? null;
  const historySessionRef = useRef<DeviceSession | null>(storageSession);
  historySessionRef.current = storageSession;
  const storageTotalRecordsRef = useRef<number | null>(storageSession?.logStorage?.totalRecords ?? null);
  storageTotalRecordsRef.current = storageSession?.logStorage?.totalRecords ?? null;
  const exportLocked = !["idle", "finished", "failed"].includes(exportTask.status);
  useEffect(() => logExportTask.subscribe(setExportTask), []);

  const refreshLogStorage = useCallback(async (session: DeviceSession) => {
    setStorageError(null);
    try {
      return await getDeviceLogStorage(session);
    } catch (error) {
      if (mounted.current && historySessionRef.current?.connectionId === session.connectionId) {
        setStorageError(userFacingErrorText(error, "logStorage"));
      }
      return null;
    }
  }, []);

  const profileId = storageSession.profile.profileId;
  const exportOnly = false;
  const supportedLogCodes = useMemo(() => profileId === 3 ? INJECTION_LOG_CODES : profileId === 2
    ? SUPPORTED_INFUSION_STORED_LOG_CODES
    : SUPPORTED_CPR_LOG_CODES, [profileId]);
  const moduleOptions = useMemo(() => [
    { value: "all", label: "全部模块" },
    ...Array.from({ length: profileId === 3 ? 4 : profileId === 2 ? 2 : 7 }, (_, index) => ({
      value: String(index + 1),
      label: profileId === 3 ? injectionLogModule(index + 1) : profileId === 2
        ? infusionStoredLogModuleLabel(index + 1)
        : logModuleLabel(index + 1),
    })),
  ], [profileId]);

  const eventOptions = useMemo(
    () => [
      { value: "all", label: "全部事件" },
      ...supportedLogCodes
        .filter((code) => module === "all" || (code >> 8) === Number(module))
        .map((code) => ({
          value: String(code),
          label: profileId === 3 ? injectionLogEvent(code) : profileId === 2 ? infusionStoredLogEventName(code) : logEventLabel(code),
        })),
    ],
    [module, profileId, supportedLogCodes],
  );
  const historyFilters = useMemo<HistoryFilters>(() => profileId === 3
    ? { startDate: "", endDate: "", level: "all" }
    : ({
    startDate,
    endDate,
    level,
    moduleId: module === "all" ? undefined : Number(module),
    eventCode: event === "all" ? undefined : Number(event),
  }), [profileId, endDate, event, level, module, startDate]);
  const logs = historyProfile ? historyLogs : localLogs;
  const filtered = useMemo(
    () => historyProfile ? logs :
      logs.filter((log) => machineLogMatchesFilters(log, historyFilters)),
    [historyFilters, historyProfile, logs],
  );
  const logPage = paginateLogs(filtered, currentPage);
  const visible = historyProfile ? filtered : logPage.items;
  const pageItems = paginationItems(logPage.page, logPage.totalPages);
  const remotePageItems = historyTotalPageCount === null
    ? []
    : paginationItems(historyPage, historyTotalPageCount);
  const historyTotalPagesRef = useRef(historyTotalPageCount);
  historyTotalPagesRef.current = historyTotalPageCount;
  const activeFilterCount = [startDate, endDate, level !== "all", module !== "all", event !== "all"]
    .filter(Boolean).length;

  /**
   * Loads a selected page and optionally refreshes its storage summary afterward.
   * @param action Page selection or explicit reset.
   * @param updateStorage Whether to refresh the storage summary after the page finishes.
   * @param retryExpired Whether an expired snapshot can reopen the first page once.
   * @returns A promise fulfilled after this query or its replacement finishes.
   */
  const queryHistory = useCallback(async function runQuery(
    action: "reset" | "next" | "previous" | number,
    updateStorage = false,
    retryExpired = true,
  ): Promise<void> {
    const session = historySessionRef.current;
    if (!session) return;
    const { connectionId, profile } = session;
    const reset = action === "reset";
    const selection = reset
      ? { connectionId, filters: historyFilters, firstPage: null }
      : historySelection.current;
    if (!selection || selection.connectionId !== connectionId || selection.filters !== historyFilters) return;
    const currentPageValue = historyPageRef.current;
    const targetPage = typeof action === "number"
      ? Math.max(1, Math.min(Math.trunc(action), historyTotalPagesRef.current ?? action))
      : action === "next"
      ? Math.min(currentPageValue + 1, historyTotalPagesRef.current ?? currentPageValue + 1)
      : action === "previous"
        ? Math.max(1, currentPageValue - 1)
        : 1;
    if (!reset && targetPage === currentPageValue) return;
    if (reset) {
      historySelection.current = selection;
      historyCursors.current = [null];
    }
    if (action === "next" && historyNextCursorRef.current) {
      historyCursors.current[targetPage - 1] = historyNextCursorRef.current;
    }
    const generation = ++historyGeneration.current;
    /** @returns Whether this query still belongs to the active connection and search. */
    const isCurrent = () => historyGeneration.current === generation && historySessionRef.current?.connectionId === connectionId;
    setHistoryQueryPage(targetPage);
    setHistoryLoading(true);
    setHistoryError("");
    if (reset) {
      const totalRecords = storageTotalRecordsRef.current;
      setHistoryLogs([]);
      setHistoryPage(1);
      setHistoryNextCursor(null);
      setHistoryCountLoading(false);
      setHistoryTotalRecordCount(historyFiltersActive(historyFilters) ? null : totalRecords);
      setHistoryTotalPageCount(
        historyFiltersActive(historyFilters)
          ? null
          : historyTotalPages(totalRecords),
      );
      historyPageRef.current = 1;
      historyNextCursorRef.current = null;
    }
    const countSource = historyCountSource(historyFilters, profile.profileId);
    const metadataOnly = countSource === "days";
    /** Reads a page over this device's active wireless transport. */
    const loadHistoryPage = profile.transport === "bluetooth" ? loadBleHistoryPage : loadWifiHistoryPage;
    /** @returns Whether a page read can open a snapshot without replacing a pending export. */
    const canOpenSnapshot = () => logExportTask.canOpenHistorySnapshot(profile);
    let storageRefresh: Promise<LogStorageInfo | null> | undefined;
    let skipRecords = 0;
    try {
      const loadPage = (cursor: HistoryCursor | null) => loadMatchingHistoryPage(
        cursor,
        10,
        async (chunkCursor, remaining) => {
          if (!isCurrent()) throw new Error("日志查询已被新的请求取消");
          const request = {
            requestId: allocateHistoryRequestId(),
            cursor: chunkCursor,
            filters: historyFilters,
            pageSize: remaining,
            scanSize: 50,
            skipRecords,
          };
          skipRecords = 0;
          const chunk = await loadHistoryPage(profile.address, request, canOpenSnapshot);
          return { records: chunk.records, nextCursor: chunk.nextCursor };
        },
      );
      let result = targetPage === 1 ? selection.firstPage : null;
      if (!result) {
        let cursor = historyCursors.current[targetPage - 1];
        if (cursor === undefined && metadataOnly) {
          const start = historyPageStart(historyCursors.current, targetPage - 1, 10);
          cursor = start.cursor;
          skipRecords = start.skipRecords;
        } else if (cursor === undefined) {
          let cachedPageIndex = historyCursors.current.length - 1;
          let walkingCursor = historyCursors.current[cachedPageIndex] ?? null;
          while (cachedPageIndex < targetPage - 1) {
            if (cachedPageIndex > 0 && walkingCursor === null) break;
            const skipped = await loadPage(walkingCursor);
            if (!isCurrent()) return;
            cachedPageIndex += 1;
            walkingCursor = skipped.nextCursor;
            historyCursors.current[cachedPageIndex] = walkingCursor;
          }
          cursor = historyCursors.current[targetPage - 1];
        }
        if (cursor === undefined || (targetPage > 1 && cursor === null && skipRecords === 0)) {
          throw new Error("History page cursor unavailable");
        }
        result = await loadPage(cursor);
      }
      if (!isCurrent()) return;
      if (targetPage === 1) selection.firstPage = result;
      historyCursors.current[targetPage] = result.nextCursor;
      setHistoryLogs(result.records.map(historicalLogToMachineLog));
      setHistoryPage(targetPage);
      setHistoryNextCursor(result.nextCursor);
      historyPageRef.current = targetPage;
      historyNextCursorRef.current = result.nextCursor;
      setHistoryLoading(false);
      if (updateStorage) storageRefresh = refreshLogStorage(session);

      if (reset && historyFiltersActive(historyFilters)) {
        setHistoryCountLoading(result.nextCursor !== null);
        let matchingRecords: number;
        if (result.nextCursor === null) {
          matchingRecords = result.records.length;
        } else if (countSource === "modules") {
          const info = await (storageRefresh ??= refreshLogStorage(session));
          const moduleRecords = info?.moduleRecords[historyFilters.moduleId! - 1];
          if (moduleRecords === undefined || !Number.isInteger(moduleRecords) || moduleRecords < 0) {
            throw new Error("日志模块统计无效");
          }
          matchingRecords = moduleRecords;
        } else {
          matchingRecords = await countMatchingHistoryRecords(async (chunkCursor) => {
            if (!isCurrent()) throw new Error("日志查询已被新的请求取消");
            const request = {
              requestId: allocateHistoryRequestId(),
              cursor: chunkCursor,
              filters: historyFilters,
              pageSize: 50,
              scanSize: 50,
              countOnly: metadataOnly,
            };
            const chunk = await loadHistoryPage(profile.address, request, canOpenSnapshot);
            return { records: chunk.records, nextCursor: chunk.nextCursor, countedRecords: chunk.countedRecords };
          }, metadataOnly ? undefined : result);
        }
        if (!isCurrent()) return;
        setHistoryTotalRecordCount(matchingRecords);
        setHistoryTotalPageCount(historyTotalPages(matchingRecords));
        setHistoryCountLoading(false);
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (retryExpired && error instanceof HistoryExportRejectedError && error.status === 1) {
        // An expired snapshot invalidates every cached cursor, including page one.
        await runQuery("reset", updateStorage || !reset, false);
        return;
      }
      setHistoryError(userFacingErrorText(error, "logHistory"));
    } finally {
      if (isCurrent()) {
        setHistoryLoading(false);
        setHistoryCountLoading(false);
        if (updateStorage) await (storageRefresh ?? refreshLogStorage(session));
      }
    }
  }, [historyFilters, refreshLogStorage]);

  async function refreshDeviceLogs(): Promise<void> {
    if (!historySessionRef.current || refreshingLogs || exportLocked) return;
    setRefreshingLogs(true);
    try {
      await queryHistory("reset", true);
    } finally {
      setRefreshingLogs(false);
    }
  }

  useEffect(() => {
    if (!historyProfile || historyFiltersActive(historyFilters)) return;
    const totalRecords = storageSession?.logStorage?.totalRecords ?? null;
    setHistoryTotalRecordCount(totalRecords);
    setHistoryTotalPageCount(historyTotalPages(totalRecords));
  }, [historyFilters, historyProfile, storageSession?.logStorage?.totalRecords]);

  useEffect(() => {
    const activeId = pageVisible && !exportOnly && !exportLocked ? historyConnectionId : null;
    const entering = activeId !== previousConnectionId.current;
    previousConnectionId.current = activeId;
    if (activeId === null) {
      setHistoryLoading(false);
      setHistoryCountLoading(false);
      return;
    }
    /** Starts the first page and loads a missing storage summary afterward. */
    const reset = () => void queryHistory("reset", storageTotalRecordsRef.current === null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (entering) reset();
    else timer = setTimeout(reset, 250);
    return () => {
      clearTimeout(timer);
      historyGeneration.current += 1;
    };
  }, [pageVisible, historyConnectionId, queryHistory, exportLocked, exportOnly]);

  // Incoming history can shrink the filtered set under the current page.
  useEffect(() => {
    if (currentPage !== logPage.page) setCurrentPage(logPage.page);
  }, [currentPage, logPage.page]);

  function applyFilter<T>(apply: (value: T) => void): (value: T) => void {
    return (value) => {
      apply(value);
      setCurrentPage(1);
    };
  }

  function goToPage(page: number): void {
    if (page === logPage.page || page < 1 || page > logPage.totalPages) return;
    setCurrentPage(page);
    scrollToLogList();
  }

  function scrollToLogList(): void {
    if (!mounted.current) return;
    onScrollTarget("");
    Taro.nextTick(() => {
      if (mounted.current) onScrollTarget("logs-list-start");
    });
  }

  async function queryHistoryAndReturnToList(action: "next" | "previous" | number): Promise<void> {
    await queryHistory(action);
    scrollToLogList();
  }

  function clearFilters(): void {
    setStartDate("");
    setEndDate("");
    setLevel("all");
    setModule("all");
    setEvent("all");
    setCurrentPage(1);
  }

  async function exportLogs(): Promise<void> {
    if (exportLocked || historyCountLoading) return;
    let format: LogExportFormat | null;
    try {
      format = await chooseExportFormat(exportOnly);
    } catch (error) {
      await Taro.showToast({ title: userFacingErrorText(error, "logExport"), icon: "none" });
      return;
    }
    if (!format) return;
    const session = historySessionRef.current;
    let localExporter: StreamingLogExporter | null = null;
    try {
      if (session) {
        historyGeneration.current += 1;
        setHistoryLoading(false);
        const totalRecords = storageTotalRecordsRef.current ?? (await refreshLogStorage(session))?.totalRecords ?? 0;
        if (historySessionRef.current?.connectionId !== session.connectionId) return;
        await logExportTask.start(
          session.profile,
          exportOnly ? { startDate: "", endDate: "", level: "all" } : historyFilters,
          format,
          totalRecords,
        );
        return;
      }

      const exportContext = {
        deviceAlias: "",
        productNumber: null,
        advertisedName: "",
        profileId: null,
        transport: null,
        address: "",
        firmware: "",
        protocolVersion: "",
      };
      const filePath = logExportFilePath(exportContext, format);
      const exporter = format === "xlsx"
        ? new LogXlsxExporter(filePath, exportContext)
        : new LogTextExporter(filePath, format, exportContext);
      localExporter = exporter;
      await exporter.start();
      await exporter.appendLogs(filtered);
      if (filtered.length === 0) {
        await exporter.abort();
        await Taro.showToast({ title: "没有可导出的记录", icon: "none" });
        return;
      }
      await exporter.finish();
      await Taro.shareFileMessage({
        filePath,
        fileName: filePath.split("/").pop() ?? `TSYD-SmartLink-日志.${format}`,
      });
    } catch (error) {
      await localExporter?.abort().catch(() => undefined);
      await Taro.showToast({ title: userFacingErrorText(error, "logExport"), icon: "none" });
    }
  }

  return (
    <View className="logs-workspace">
        <LogStorageBar
          storage={storageSession?.logStorage ?? null}
          status={storageSession?.logStorageStatus ?? "ready"}
          profileId={storageSession?.profile.profileId}
          error={storageError}
          onRefresh={storageSession
            ? () => void refreshLogStorage(storageSession)
            : undefined}

        />

        {!exportOnly && profileId !== 3 && <View className={`log-filters surface ${filtersOpen ? "filters-open" : ""}`}>
          <View className="filter-panel-heading">
            <Button className="filter-panel-toggle" aria-label={filtersOpen ? "收起日志筛选" : "展开日志筛选"} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((open) => !open)}>
            <View className="filter-panel-title">
              <View className="filter-panel-icon">
                <AppIcon name="search" tone="primary" />
              </View>
              <Text>日志筛选</Text>
              {activeFilterCount > 0 && <Text className="filter-count-badge">{activeFilterCount} 项</Text>}
            </View>
            </Button>
            <Button className="clear-button" size="mini" aria-label="清除筛选" disabled={exportLocked || activeFilterCount === 0} onClick={clearFilters}>
              <View className="clear-button-visual">
                <AppIcon name="refresh" tone="muted" />
              </View>
            </Button>
          </View>

          {filtersOpen && (
          <View className="filter-panel-body">
          <View className="date-filter-row">
            <DateFilter label="开始日期" value={startDate} disabled={exportLocked} onChange={applyFilter(setStartDate)} />
            <DateFilter label="结束日期" value={endDate} disabled={exportLocked} onChange={applyFilter(setEndDate)} />
          </View>
          <OptionFilter
            label="级别"
            disabled={exportLocked}
            options={levelOptions.map((option) => option.label)}
            value={levelOptions.findIndex((option) => option.value === level)}
            onChange={applyFilter((index: number) =>
              setLevel(levelOptions[index]?.value ?? "all"),
            )}
          />
          <OptionFilter
            label="模块"
            disabled={exportLocked}
            options={moduleOptions.map((option) => option.label)}
            value={Math.max(0, moduleOptions.findIndex((option) => option.value === module))}
            onChange={applyFilter((index: number) => {
              const nextModule = moduleOptions[index]?.value ?? "all";
              setModule(nextModule);
              if (
                event !== "all" &&
                nextModule !== "all" &&
                (Number(event) >> 8) !== Number(nextModule)
              ) {
                setEvent("all");
              }
            })}
          />
          <OptionFilter
            label="事件"
            disabled={exportLocked}
            options={eventOptions.map((option) => option.label)}
            value={Math.max(0, eventOptions.findIndex((option) => option.value === event))}
            onChange={applyFilter((index: number) => setEvent(eventOptions[index]?.value ?? "all"))}
          />
          </View>
          )}
        </View>

        }

        <View id="logs-list-start" className="log-list-toolbar surface">
          <Text className="log-count">
            {exportOnly ? `共 ${storageSession.logStorage?.totalRecords ?? "--"} 条设备记录` : historyProfile
              ? historyTotalRecordCount === null
                ? storageSession.logStorageStatus === "failed" && !historyFiltersActive(historyFilters)
                  ? `第 ${historyPage} 页 · 当前 ${visible.length} 条（总条数读取失败）`
                  : `第 ${historyPage} 页 · 当前 ${visible.length} 条（正在统计总条数）`
                : historyTotalRecordCount === 0
                  ? "0 条设备记录"
                  : visible.length === 0
                    ? `共 ${historyTotalRecordCount} 条设备记录`
                    : `第 ${(historyPage - 1) * 10 + 1}–${(historyPage - 1) * 10 + visible.length} 条，共 ${historyTotalRecordCount} 条`
              : logPage.totalItems === 0
              ? "0 条机器记录"
              : `第 ${logPage.startIndex}–${logPage.endIndex} 条，共 ${logPage.totalItems} 条`}
          </Text>
          {!exportOnly && <LogRefreshButton
            loading={refreshingLogs}
            disabled={!historyProfile || historyLoading || refreshingLogs || exportLocked}
            onClick={() => void refreshDeviceLogs()}
          />}
          <Button className="export-button" size="mini" disabled={historyLoading || historyCountLoading || exportLocked} onClick={() => void exportLogs()}>
            <IconLabel icon="file-down" label={exportLocked ? `已扫描 ${exportTask.scanned} 条` : exportOnly ? "全量导出" : "导出"} tone="content" />
          </Button>
        </View>

        {!exportOnly && <>
        {historyError && (
          <View className="logs-query-error surface" role="alert">
            <Text>{historyError}</Text>
          </View>
        )}
        {historyLoading ? (
          <View className="logs-query-loading surface">
            <AppIcon name="refresh" tone="primary" className="query-state-spinner" />
            <Text>{`正在查询第 ${historyQueryPage} 页`}</Text>
          </View>
        ) : (
          <>
            {historyCountLoading && (
              <View className="logs-query-counting surface">
                <AppIcon name="refresh" tone="primary" className="query-state-spinner" />
                <Text>正在统计当前筛选条件下的总条数和总页数…</Text>
              </View>
            )}
            {visible.length === 0 ? (
              <View className="logs-empty surface">
                <AppIcon name="search" tone="muted" />
                <Text>没有匹配的日志</Text>
              </View>
            ) : (
              <>
                <View className="log-list">
                  {visible.map((log) => <LogCard key={log.id} log={log} />)}
                </View>
                {!historyProfile && logPage.totalPages > 1 && (
                  <View className="log-pagination surface">
                    <Text className="log-page-status">
                      第 {logPage.page} 页，共 {logPage.totalPages} 页
                    </Text>
                    <View className="log-page-buttons">
                      <Button
                        className="page-button page-direction"
                        disabled={logPage.page === 1}
                        aria-label="上一页"
                        onClick={() => goToPage(logPage.page - 1)}
                      >
                        ‹
                      </Button>
                      {pageItems.map((item) =>
                        typeof item === "number" ? (
                          <Button
                            key={item}
                            className={`page-button ${item === logPage.page ? "is-current" : ""}`}
                            aria-label={`第 ${item} 页`}
                            onClick={() => goToPage(item)}
                          >
                            {item}
                          </Button>
                        ) : (
                          <Text key={item} className="page-ellipsis">…</Text>
                        ),
                      )}
                      <Button
                        className="page-button page-direction"
                        disabled={logPage.page === logPage.totalPages}
                        aria-label="下一页"
                        onClick={() => goToPage(logPage.page + 1)}
                      >
                        ›
                      </Button>
                    </View>
                  </View>
                )}
              </>
            )}
          </>
        )}
        {historyProfile && !historyLoading && (
          <View className="log-pagination remote-log-pagination surface">
            <Text className="log-page-status">
              {historyTotalPageCount === null
                ? storageSession.logStorageStatus === "failed" && !historyFiltersActive(historyFilters)
                  ? `第 ${historyPage} 页，总页数读取失败`
                  : `第 ${historyPage} 页，正在统计总页数`
                : `第 ${historyPage} 页，共 ${historyTotalPageCount} 页`}
            </Text>
            <View className="log-page-buttons">
              <Button
                className="page-button page-direction"
                aria-label="上一页"
                disabled={historyPage === 1 || historyCountLoading || exportLocked}
                onClick={() => void queryHistoryAndReturnToList("previous")}
              >
                ‹
              </Button>
              {remotePageItems.map((item) => typeof item === "number" ? (
                <Button
                  key={item}
                  className={`page-button ${item === historyPage ? "is-current" : ""}`}
                  aria-label={`第 ${item} 页`}
                  disabled={item === historyPage || historyLoading || historyCountLoading || exportLocked}
                  onClick={() => void queryHistoryAndReturnToList(item)}
                >
                  {item}
                </Button>
              ) : (
                <Text key={item} className="page-ellipsis">…</Text>
              ))}
              <Button
                className="page-button page-direction"
                aria-label="下一页"
                disabled={historyNextCursor === null || (historyTotalPageCount !== null && historyPage >= historyTotalPageCount) || historyCountLoading || exportLocked}
                onClick={() => void queryHistoryAndReturnToList("next")}
              >
                ›
              </Button>
            </View>
          </View>
        )}
        </>}
    </View>
  );
}

async function chooseExportFormat(exportOnly = false): Promise<LogExportFormat | null> {
  try {
    const result = await Taro.showActionSheet({
      alertText: exportOnly ? "选择导出格式（导出全部日志）" : "选择导出格式（导出当前筛选条件下的日志）",
      itemList: ["CSV（逗号分隔）", "TXT（纯文本）", "XLSX（Excel）"],
    });
    return (["csv", "txt", "xlsx"] as const)[result.tapIndex] ?? null;
  } catch (error) {
    const message = rawErrorText(error);
    if (/cancel/i.test(message)) return null;
    throw error;
  }
}

function DateFilter({
  label,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const pickerValue = value || todayIsoDate();
  return (
    <View className="filter-field">
      <Text className="filter-label">{label}</Text>
      <Picker disabled={disabled} mode="date" value={pickerValue} onChange={(change) => onChange(String(change.detail.value))}>
        <View className={`picker-field ${value ? "" : "picker-placeholder"}`}>{value || "请选择日期"}</View>
      </Picker>
    </View>
  );
}

function todayIsoDate(): string {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
}

function OptionFilter({
  label,
  options,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  options: string[];
  value: number;
  disabled?: boolean;
  onChange: (index: number) => void;
}) {
  return (
    <View className="filter-field">
      <Text className="filter-label">{label}</Text>
      <Picker disabled={disabled} mode="selector" range={options} value={value} onChange={(change) => onChange(Number(change.detail.value))}>
        <View className="picker-field">{options[value] ?? options[0]}</View>
      </Picker>
    </View>
  );
}

function LogCard({ log }: { log: MachineLog }) {
  return (
    <View className="log-card surface">
      <View className="log-card-heading">
        <Text className={`badge badge-${levelTone(log.level)}`}>{levelLabel(log.level)}</Text>
        <Text className="log-time">{formatLogTimestamp(log)}</Text>
      </View>
      <View className="log-record">
        <Text className="log-event">{log.event || "--"}</Text>
        <Text className="log-module">{log.module || "--"}</Text>
      </View>
      {log.summary && log.summary !== log.event && <Text className="log-summary">{log.summary}</Text>}
    </View>
  );
}

function levelTone(level: LogLevel): string {
  if (level === "ERROR") return "error";
  if (level === "WARN") return "warning";
  if (level === "DEBUG") return "info";
  return "success";
}

function levelLabel(level: LogLevel): string {
  return levelOptions.find((option) => option.value === level)?.label ?? level;
}
