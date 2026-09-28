import { navigateApp } from "../../services/navigation";
import { FixedDeviceWorkspace } from "../../components/device-workspace-header/fixed-device-workspace";
import { createInjectionCurrentAlarms } from "../../services/injection-pump";
import { INJECTION_LOG_CODES, injectionLogModule, injectionLogEvent } from "../../protocol/injection-log";
import { injectionModel } from "../../protocol/injection-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Picker, Text, View } from "@tarojs/components";
import { Button } from "../../components/app-button/app-button";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import { IconLabel } from "../../components/icon-label/icon-label";
import {
  DeviceWorkspaceHeader,
  type DeviceWorkspaceTab,
} from "../../components/device-workspace-header/device-workspace-header";
import { LogStorageBar } from "../../components/log-storage-bar/log-storage-bar";
import { LogRefreshButton } from "../../components/log-refresh-button/log-refresh-button";
import { RealtimeAlarmCenter } from "../../components/realtime-alarm-center/realtime-alarm-center";
import {
  disconnectSession,
} from "../../services/device-controller";
import { CPR_MODEL_NAME, infusionPumpDisplayModel } from "../../services/device-identification";
import { createInfusionCurrentAlarm } from "../../services/infusion-pump";
import { createCprCurrentAlarm } from "../../services/cpr-alarm";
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
} from "../../services/log-view";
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
import {
  loadBleHistoryPage,
  loadBleLogStorage,
} from "../../transports/ble-transport";
import {
  loadWifiHistoryPage,
  loadWifiLogStorage,
} from "../../transports/wifi-transport";
import type {
  DeviceProfile,
  HistoryCursor,
  HistoryFilters,
  LogLevel,
  MachineLog,
} from "../../services/types";
import {
  getSessionLogs,
  historicalLogToMachineLog,
  setActiveSession,
  setSessionLogStorage,
} from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./logs.css";

type LevelFilter = LogLevel | "all";

const levelOptions: Array<{ value: LevelFilter; label: string }> = [
  { value: "all", label: "全部级别" },
  { value: "INFO", label: "信息" },
  { value: "WARN", label: "警告" },
  { value: "ERROR", label: "故障" },
  { value: "DEBUG", label: "调试" },
];

export default function LogsPage({ requiredProfileId }: { requiredProfileId?: number } = {}) {
  const snapshot = useAppStore();
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [module, setModule] = useState("all");
  const [event, setEvent] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [scrollTarget, setScrollTarget] = useState("");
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
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState("");
  const [exportTask, setExportTask] = useState(logExportTask.getSnapshot());
  const historyPageRef = useRef(1);
  const historyNextCursorRef = useRef<HistoryCursor | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  const historyGeneration = useRef(0);

  const storageSession = useMemo(() => {
    const matching = requiredProfileId === undefined
      ? snapshot.sessions
      : snapshot.sessions.filter((item) => item.profile.profileId === requiredProfileId);
    return matching.find(
      (item) => item.profile.sessionId === snapshot.activeSessionId,
    ) ?? matching[0] ?? null;
  }, [requiredProfileId, snapshot.activeSessionId, snapshot.sessions]);

  useEffect(() => {
    if (storageSession && snapshot.activeSessionId !== storageSession.profile.sessionId) {
      setActiveSession(storageSession.profile.sessionId);
    }
  }, [snapshot.activeSessionId, storageSession]);
  const localLogs = useMemo(
    () => {
      if (!storageSession) return [];
      const logs = getSessionLogs(storageSession);
      return storageSession.profile.profileId === 3 ? logs
        : logs.sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`));
    },
    [storageSession],
  );
  const currentAlarm = useMemo(
    () => storageSession?.profile.profileId === 2
      ? createInfusionCurrentAlarm(
          storageSession.infusionTelemetry?.faultCode ?? 0,
          storageSession.lastSync,
        )
      : storageSession?.profile.profileId === 1
        ? createCprCurrentAlarm(storageSession.status?.faultCode ?? 0, storageSession.lastSync)
        : null,
    [storageSession],
  );
  const [storageError, setStorageError] = useState<string | null>(null);
  const historyProfile = storageSession?.profile ?? null;
  const historyProfileKey = historyProfile
    ? `${historyProfile.sessionId}:${historyProfile.transport}:${historyProfile.address}`
    : "";
  const historyProfileRef = useRef<DeviceProfile | null>(historyProfile);
  historyProfileRef.current = historyProfile;
  const storageTotalRecordsRef = useRef<number | null>(storageSession?.logStorage?.totalRecords ?? null);
  storageTotalRecordsRef.current = storageSession?.logStorage?.totalRecords ?? null;
  const exportLocked = !["idle", "finished", "failed"].includes(exportTask.status);
  const headerModelName = storageSession?.profile.profileId === 3 ? injectionModel(storageSession.profile.advertisedName)?.model : storageSession?.profile.profileId === 2
    ? infusionPumpDisplayModel(
        storageSession.profile.productNumber,
        storageSession.profile.advertisedName,
        "输液泵",
      )
    : storageSession?.profile.profileId === 1
      ? CPR_MODEL_NAME
      : undefined;

  useEffect(() => logExportTask.subscribe(setExportTask), []);

  const refreshLogStorage = useCallback(async (profile: DeviceProfile) => {
    setSessionLogStorage(profile.sessionId, "loading");
    setStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      setSessionLogStorage(profile.sessionId, "ready", info);
      return info;
    } catch (error) {
      setStorageError(userFacingErrorText(error, "logStorage"));
      setSessionLogStorage(profile.sessionId, "failed");
      return null;
    }
  }, []);

  const profileId = storageSession?.profile.profileId ?? requiredProfileId ?? 1;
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

  const queryHistory = useCallback(async (
    action: "reset" | "next" | "previous" | number,
    refreshedTotalRecords?: number,
  ) => {
    const profile = historyProfileRef.current;
    if (!profile) return;
    const currentPageValue = historyPageRef.current;
    const targetPage = typeof action === "number"
      ? Math.max(1, Math.min(Math.trunc(action), historyTotalPagesRef.current ?? action))
      : action === "next"
      ? Math.min(currentPageValue + 1, historyTotalPagesRef.current ?? currentPageValue + 1)
      : action === "previous"
        ? Math.max(1, currentPageValue - 1)
        : 1;
    if (action === "reset") historyCursors.current = [null];
    if (action === "next" && historyNextCursorRef.current) {
      historyCursors.current[targetPage - 1] = historyNextCursorRef.current;
    }
    const generation = ++historyGeneration.current;
    setHistoryQueryPage(targetPage);
    setHistoryLoading(true);
    setHistoryError("");
    if (action === "reset") {
      const totalRecords = refreshedTotalRecords ?? storageTotalRecordsRef.current;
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
    let skipRecords = 0;
    try {
      const loadPage = (cursor: HistoryCursor | null) => loadMatchingHistoryPage(
        cursor,
        10,
        async (chunkCursor, remaining) => {
          if (historyGeneration.current !== generation) throw new Error("日志查询已被新的请求取消");
          const request = {
            requestId: allocateHistoryRequestId(),
            cursor: chunkCursor,
            filters: historyFilters,
            pageSize: remaining,
            scanSize: 50,
            skipRecords,
          };
          skipRecords = 0;
          const chunk = profile.transport === "bluetooth"
            ? await loadBleHistoryPage(profile.address, request)
            : await loadWifiHistoryPage(profile.address, request);
          return { records: chunk.records, nextCursor: chunk.nextCursor };
        },
      );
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
          if (historyGeneration.current !== generation) return;
          cachedPageIndex += 1;
          walkingCursor = skipped.nextCursor;
          historyCursors.current[cachedPageIndex] = walkingCursor;
        }
        cursor = historyCursors.current[targetPage - 1];
      }
      if (cursor === undefined || (targetPage > 1 && cursor === null && skipRecords === 0)) {
        throw new Error("History page cursor unavailable");
      }
      const result = await loadPage(cursor);
      if (historyGeneration.current !== generation) return;
      historyCursors.current[targetPage] = result.nextCursor;
      setHistoryLogs(result.records.map(historicalLogToMachineLog));
      setHistoryPage(targetPage);
      setHistoryNextCursor(result.nextCursor);
      historyPageRef.current = targetPage;
      historyNextCursorRef.current = result.nextCursor;
      setHistoryLoading(false);

      if (action === "reset" && historyFiltersActive(historyFilters)) {
        setHistoryCountLoading(true);
        let matchingRecords: number;
        if (countSource === "modules") {
          const info = profile.transport === "bluetooth"
            ? await loadBleLogStorage(profile.address) : await loadWifiLogStorage(profile.address);
          matchingRecords = info.moduleRecords[historyFilters.moduleId! - 1];
          if (!Number.isInteger(matchingRecords) || matchingRecords < 0) throw new Error("日志模块统计无效");
        } else {
          matchingRecords = await countMatchingHistoryRecords(async (chunkCursor) => {
            if (historyGeneration.current !== generation) throw new Error("日志查询已被新的请求取消");
            const request = {
              requestId: allocateHistoryRequestId(),
              cursor: chunkCursor,
              filters: historyFilters,
              pageSize: 50,
              scanSize: 50,
              countOnly: metadataOnly,
            };
            const chunk = profile.transport === "bluetooth"
              ? await loadBleHistoryPage(profile.address, request)
              : await loadWifiHistoryPage(profile.address, request);
            return { records: chunk.records, nextCursor: chunk.nextCursor, countedRecords: chunk.countedRecords };
          }, metadataOnly ? undefined : result);
        }
        if (historyGeneration.current !== generation) return;
        setHistoryTotalRecordCount(matchingRecords);
        setHistoryTotalPageCount(historyTotalPages(matchingRecords));
        setHistoryCountLoading(false);
      }
    } catch (error) {
      if (historyGeneration.current === generation) {
        setHistoryError(userFacingErrorText(error, "logHistory"));
      }
    } finally {
      if (historyGeneration.current === generation) {
        setHistoryLoading(false);
        setHistoryCountLoading(false);
      }
    }
  }, [historyFilters]);

  async function refreshDeviceLogs(): Promise<void> {
    const profile = historyProfileRef.current;
    if (!profile || refreshingLogs || exportLocked) return;
    setRefreshingLogs(true);
    const generation = historyGeneration.current;
    try {
      const info = await refreshLogStorage(profile);
      if (historyGeneration.current !== generation) return;
      await queryHistory("reset", info?.totalRecords);
    } finally {
      setRefreshingLogs(false);
    }
  }

  useEffect(() => {
    const profile = historyProfileRef.current;
    if (profile?.profileId === 3) void refreshLogStorage(profile);
  }, [historyProfileKey, refreshLogStorage]);

  useEffect(() => {
    if (!historyProfile || historyFiltersActive(historyFilters)) return;
    const totalRecords = storageSession?.logStorage?.totalRecords ?? null;
    setHistoryTotalRecordCount(totalRecords);
    setHistoryTotalPageCount(historyTotalPages(totalRecords));
  }, [historyFilters, historyProfile, storageSession?.logStorage?.totalRecords]);

  useEffect(() => {
    if (!historyProfile) {
      historyGeneration.current += 1;
      setHistoryLogs([]);
      setHistoryError("");
      return;
    }
    if (exportOnly || exportLocked) return;
    const timer = setTimeout(() => void queryHistory("reset"), 250);
    return () => {
      clearTimeout(timer);
      historyGeneration.current += 1;
    };
  }, [historyProfileKey, queryHistory, exportLocked, exportOnly]);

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
    setScrollTarget("");
    Taro.nextTick(() => setScrollTarget("logs-list-start"));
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

  function selectWorkspaceTab(tab: DeviceWorkspaceTab): void {
    if (tab === "logs") return;
    void navigateApp(`/workspace/device/device?tab=${tab}`);
  }

  async function handleDisconnect(): Promise<void> {
    if (!storageSession || disconnecting) return;
    setDisconnecting(true);
    setDisconnectError("");
    try {
      await disconnectSession(storageSession.profile);
      await navigateApp("/pages/overview/overview");
    } catch (error) {
      setDisconnectError(userFacingErrorText(error, "deviceDisconnect"));
    } finally {
      setDisconnecting(false);
    }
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
    const profile = historyProfileRef.current;
    let localExporter: StreamingLogExporter | null = null;
    try {
      if (profile) {
        historyGeneration.current += 1;
        setHistoryLoading(false);
        await logExportTask.start(
          profile,
          exportOnly ? { startDate: "", endDate: "", level: "all" } : historyFilters,
          format,
          storageSession?.logStorage?.totalRecords ?? 0,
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
    <AppChrome page="logs">
      <FixedDeviceWorkspace className="logs-workspace" scrollIntoView={scrollTarget} header={storageSession ? (
        <DeviceWorkspaceHeader
          session={storageSession}
          activeTab="logs"
          disconnecting={disconnecting}
          modelName={headerModelName}
          onSelectTab={selectWorkspaceTab}
          onDisconnect={() => void handleDisconnect()}
        />
      ) : null}>
        {!storageSession ? (
          <View className="logs-no-session surface">
            <View className="logs-no-session-icon">
              <AppIcon name={requiredProfileId === 2 ? "infusion-pump" : "devices"} tone="primary" />
            </View>
            <Text className="logs-no-session-title">
              {requiredProfileId === 2 ? "未选择输液泵" : "未选择设备"}
            </Text>
            <Button className="primary-button logs-no-session-action" onClick={() => void navigateApp("/pages/overview/overview")}>
              设备
            </Button>
          </View>
        ) : (
        <>

        {disconnectError && <View className="disconnect-error" role="alert">{disconnectError}</View>}
        <View className="logs-section-heading"><Text>日志</Text></View>
        <LogStorageBar
          storage={storageSession?.logStorage ?? null}
          status={storageSession?.logStorageStatus ?? "ready"}
          profileId={storageSession?.profile.profileId}
          error={storageError}
          onRefresh={storageSession
            ? () => void refreshLogStorage(storageSession.profile)
            : undefined}
          unavailableText={storageSession
            ? undefined
            : snapshot.sessions.length === 0
              ? "连接设备后查看日志占用"
              : "请选择一台设备查看日志占用"}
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
            <IconLabel icon="file-down" label={exportLocked ? `导出中 ${exportTask.matched} 条` : exportOnly ? "全量导出" : "导出"} tone="content" />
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
                  disabled={historyLoading || historyCountLoading || exportLocked}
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
        </>
        )}
        {storageSession && (
          <RealtimeAlarmCenter sourceId={storageSession.profile.sessionId}
            currentAlarms={storageSession.profile.profileId === 3 ? createInjectionCurrentAlarms(storageSession.injectionTelemetry, storageSession.lastSync) : undefined}
            profileId={storageSession.profile.profileId}
            logs={storageSession.liveLogs}
            currentAlarm={currentAlarm}
          />
        )}
      </FixedDeviceWorkspace>
    </AppChrome>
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
      <Text className="log-summary">{log.summary || "--"}</Text>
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
