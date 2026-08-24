import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Picker, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import { AppIcon } from "../../components/app-icon/app-icon";
import { LogStorageBar } from "../../components/log-storage-bar/log-storage-bar";
import {
  countMatchingHistoryRecords,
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
  allocateHistoryRequestId,
  type HistoryPageRequest,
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
  setSessionLogStorage,
} from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./logs.css";

type LevelFilter = LogLevel | "all";

const levelOptions: Array<{ value: LevelFilter; label: string }> = [
  { value: "all", label: "全部等级" },
  { value: "INFO", label: "信息" },
  { value: "WARN", label: "警告" },
  { value: "ERROR", label: "故障" },
  { value: "DEBUG", label: "调试" },
];

const moduleOptions = [
  { value: "all", label: "全部模块" },
  ...Array.from({ length: 7 }, (_, index) => ({
    value: String(index + 1),
    label: logModuleLabel(index + 1),
  })),
];

export default function LogsPage() {
  const snapshot = useAppStore();
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [module, setModule] = useState("all");
  const [event, setEvent] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [historyLogs, setHistoryLogs] = useState<MachineLog[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyNextCursor, setHistoryNextCursor] = useState<HistoryCursor | null>(null);
  const [historyTotalPageCount, setHistoryTotalPageCount] = useState<number | null>(1);
  const [historyCountLoading, setHistoryCountLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [exportTask, setExportTask] = useState(logExportTask.getSnapshot());
  const historyPageRef = useRef(1);
  const historyNextCursorRef = useRef<HistoryCursor | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  const historyGeneration = useRef(0);

  const localLogs = useMemo(() => {
    const sessions = snapshot.activeSessionId
      ? snapshot.sessions.filter((item) => item.profile.sessionId === snapshot.activeSessionId)
      : snapshot.sessions;
    return sessions
      .flatMap(getSessionLogs)
      .sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`));
  }, [snapshot.activeSessionId, snapshot.sessions]);
  // 容量条只能描述一台设备。未选中设备时列表会混合多台设备的日志，
  // 只有恰好一台在线才能确定这条占用条属于谁，否则不显示。
  const storageSession = useMemo(() => {
    if (snapshot.activeSessionId === null) {
      return snapshot.sessions.length === 1 ? snapshot.sessions[0] : null;
    }
    return (
      snapshot.sessions.find((item) => item.profile.sessionId === snapshot.activeSessionId) ?? null
    );
  }, [snapshot.activeSessionId, snapshot.sessions]);
  const [storageError, setStorageError] = useState<string | null>(null);
  const historyProfile = storageSession?.profile ?? null;
  const historyProfileKey = historyProfile
    ? `${historyProfile.transport}:${historyProfile.address}`
    : "";
  const historyProfileRef = useRef<DeviceProfile | null>(historyProfile);
  historyProfileRef.current = historyProfile;
  const exportLocked = !["idle", "finished", "failed"].includes(exportTask.status);

  useEffect(() => logExportTask.subscribe(setExportTask), []);

  const refreshLogStorage = useCallback(async (profile: DeviceProfile) => {
    setSessionLogStorage(profile.sessionId, "loading");
    setStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      setSessionLogStorage(profile.sessionId, "ready", info);
    } catch (error) {
      setStorageError(userFacingErrorText(error, "logStorage"));
      setSessionLogStorage(profile.sessionId, "failed");
    }
  }, []);

  const eventOptions = useMemo(
    () => [
      { value: "all", label: "全部事件" },
      ...SUPPORTED_CPR_LOG_CODES
        .filter((code) => module === "all" || (code >> 8) === Number(module))
        .map((code) => ({ value: String(code), label: logEventLabel(code) })),
    ],
    [module],
  );
  const normalizedQuery = query.trim().toLowerCase();
  const historyFilters = useMemo<HistoryFilters>(() => ({
    query: normalizedQuery,
    startDate,
    endDate,
    level,
    moduleId: module === "all" ? undefined : Number(module),
    eventCode: event === "all" ? undefined : Number(event),
  }), [endDate, event, level, module, normalizedQuery, startDate]);
  const logs = historyProfile ? historyLogs : localLogs;
  const filtered = useMemo(
    () => historyProfile ? logs :
      logs.filter((log) => machineLogMatchesFilters(log, historyFilters)),
    [historyFilters, historyProfile, logs],
  );
  const logPage = paginateLogs(filtered, currentPage);
  const visible = historyProfile ? filtered : logPage.items;
  const pageItems = paginationItems(logPage.page, logPage.totalPages);
  const activeFilterCount = [normalizedQuery, startDate, endDate, level !== "all", module !== "all", event !== "all"]
    .filter(Boolean).length;

  const queryHistory = useCallback(async (action: "reset" | "next" | "previous") => {
    const profile = historyProfileRef.current;
    if (!profile) return;
    const currentPageValue = historyPageRef.current;
    const targetPage = action === "next"
      ? currentPageValue + 1
      : action === "previous"
        ? Math.max(1, currentPageValue - 1)
        : 1;
    if (action === "reset") historyCursors.current = [null];
    if (action === "next" && historyNextCursorRef.current) {
      historyCursors.current[targetPage - 1] = historyNextCursorRef.current;
    }
    const cursor = historyCursors.current[targetPage - 1] ?? null;
    const generation = ++historyGeneration.current;
    setHistoryLoading(true);
    setHistoryError("");
    if (action === "reset") {
      setHistoryLogs([]);
      setHistoryPage(1);
      setHistoryNextCursor(null);
      setHistoryCountLoading(false);
      setHistoryTotalPageCount(
        historyFiltersActive(historyFilters)
          ? null
          : historyTotalPages(storageSession?.logStorage?.totalRecords),
      );
      historyPageRef.current = 1;
      historyNextCursorRef.current = null;
    }
    try {
      const result = await loadMatchingHistoryPage(
        cursor,
        10,
        async (chunkCursor, remaining) => {
          const request = {
            requestId: allocateHistoryRequestId(),
            cursor: chunkCursor,
            filters: historyFilters,
            pageSize: remaining,
            scanSize: 50,
          };
          const chunk = profile.transport === "bluetooth"
            ? await loadBleHistoryPage(profile.address, request)
            : await loadWifiHistoryPage(profile.address, request);
          return { records: chunk.records, nextCursor: chunk.nextCursor };
        },
      );
      if (historyGeneration.current !== generation) return;
      setHistoryLogs(result.records.map(historicalLogToMachineLog));
      setHistoryPage(targetPage);
      setHistoryNextCursor(result.nextCursor);
      historyPageRef.current = targetPage;
      historyNextCursorRef.current = result.nextCursor;
      setHistoryLoading(false);

      if (action === "reset" && historyFiltersActive(historyFilters)) {
        setHistoryCountLoading(true);
        const matchingRecords = await countMatchingHistoryRecords(async (chunkCursor) => {
          const request = {
            requestId: allocateHistoryRequestId(),
            cursor: chunkCursor,
            filters: historyFilters,
            pageSize: 50,
            scanSize: 50,
          };
          const chunk = profile.transport === "bluetooth"
            ? await loadBleHistoryPage(profile.address, request)
            : await loadWifiHistoryPage(profile.address, request);
          return { records: chunk.records, nextCursor: chunk.nextCursor };
        });
        if (historyGeneration.current !== generation) return;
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
  }, [historyFilters, storageSession?.logStorage?.totalRecords]);

  useEffect(() => {
    if (!historyProfile) {
      historyGeneration.current += 1;
      setHistoryLogs([]);
      setHistoryError("");
      return;
    }
    if (exportLocked) return;
    const timer = setTimeout(() => void queryHistory("reset"), 250);
    return () => clearTimeout(timer);
  }, [historyProfileKey, queryHistory, exportLocked]);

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
  }

  function clearFilters(): void {
    setQuery("");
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
      format = await chooseExportFormat();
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
          historyFilters,
          format,
          storageSession?.logStorage?.totalRecords ?? 0,
        );
        return;
      }

      const filePath = logExportFilePath("设备日志", format);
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
      <ScrollView className="screen-scroll logs-scroll" scrollY>
        <View className="logs-heading">
          <View>
            <Text className="logs-title">日志</Text>
          </View>
          <Button className="export-button" disabled={historyLoading || historyCountLoading || exportLocked} onClick={() => void exportLogs()}>
            <AppIcon name="file-down" tone="on-primary" />
            <Text>{exportLocked ? `导出中 ${exportTask.matched} 条` : "导出"}</Text>
          </Button>
        </View>

        {storageSession && (
          <LogStorageBar
            storage={storageSession.logStorage}
            status={storageSession.logStorageStatus}
            error={storageError}
            onRefresh={() => void refreshLogStorage(storageSession.profile)}
          />
        )}

        <View className="log-search-row">
          <View className="filter-input-shell">
            <AppIcon name="search" tone="muted" />
            <Input
              className="filter-input"
              disabled={historyLoading || exportLocked}
              value={query}
              placeholder="搜索日志"
              onInput={applyFilter((input: { detail: { value: string } }) =>
                setQuery(input.detail.value),
              )}
            />
          </View>
          <Button className={`filter-toggle ${filtersOpen || activeFilterCount > 0 ? "is-active" : ""}`} disabled={exportLocked} onClick={() => setFiltersOpen((open) => !open)}>
            <Text>筛选{activeFilterCount > 0 ? ` ${activeFilterCount}` : ""}</Text>
          </Button>
        </View>

        {filtersOpen && (
          <View className="log-filters surface">
            <View className="filter-panel-heading">
              <View className="filter-panel-title">
                <AppIcon name="search" tone="primary" />
                <Text>筛选条件</Text>
                {activeFilterCount > 0 && <Text className="filter-count-badge">{activeFilterCount} 项</Text>}
              </View>
              <Button className="clear-button" disabled={exportLocked || activeFilterCount === 0} onClick={clearFilters}>
                <AppIcon name="refresh" tone="muted" />
                <Text>清除</Text>
              </Button>
            </View>
            <View className="date-filter-row">
              <DateFilter label="开始日期" value={startDate} disabled={exportLocked} onChange={applyFilter(setStartDate)} />
              <DateFilter label="结束日期" value={endDate} disabled={exportLocked} onChange={applyFilter(setEndDate)} />
            </View>
            <OptionFilter
              label="等级"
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

        <Text className="log-count">
          {historyProfile
            ? `第 ${historyPage} 页，本页 ${visible.length} 条机器记录`
            : logPage.totalItems === 0
            ? "0 条机器记录"
            : `第 ${logPage.startIndex}–${logPage.endIndex} 条，共 ${logPage.totalItems} 条`}
        </Text>

        {historyError && <View className="logs-query-error surface">{historyError}</View>}
        {(historyLoading || historyCountLoading) && (
          <View className="logs-query-loading surface">
            <Text>{historyCountLoading ? "正在统计当前筛选条件下的总页数…" : `正在读取第 ${historyPage} 页设备历史…`}</Text>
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
                    className="page-button"
                    disabled={logPage.page === 1}
                    onClick={() => goToPage(logPage.page - 1)}
                  >
                    ‹
                  </Button>
                  {pageItems.map((item) =>
                    typeof item === "number" ? (
                      <Button
                        key={item}
                        className={`page-button ${item === logPage.page ? "is-current" : ""}`}
                        onClick={() => goToPage(item)}
                      >
                        {item}
                      </Button>
                    ) : (
                      <Text key={item} className="page-ellipsis">…</Text>
                    ),
                  )}
                  <Button
                    className="page-button"
                    disabled={logPage.page === logPage.totalPages}
                    onClick={() => goToPage(logPage.page + 1)}
                  >
                    ›
                  </Button>
                </View>
              </View>
            )}
          </>
        )}
        {historyProfile && (
          <View className="log-pagination surface">
            <Text className="log-page-status">
              {historyTotalPageCount === null
                ? `第 ${historyPage} 页，正在统计总页数`
                : `第 ${historyPage} 页，共 ${historyTotalPageCount} 页`}
            </Text>
            <View className="log-page-buttons">
              <Button
                className="page-button"
                disabled={historyPage === 1 || historyLoading || historyCountLoading || exportLocked}
                onClick={() => void queryHistory("previous")}
              >
                ‹
              </Button>
              <Button
                className="page-button"
                disabled={historyNextCursor === null || historyLoading || historyCountLoading || exportLocked}
                onClick={() => void queryHistory("next")}
              >
                ›
              </Button>
            </View>
          </View>
        )}
      </ScrollView>
    </AppChrome>
  );
}

async function chooseExportFormat(): Promise<LogExportFormat | null> {
  try {
    const result = await Taro.showActionSheet({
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
  return (
    <View className="filter-field">
      <Text className="filter-label">{label}</Text>
      <Picker disabled={disabled} mode="date" value={value || "2026-01-01"} onChange={(change) => onChange(String(change.detail.value))}>
        <View className={`picker-field ${value ? "" : "picker-placeholder"}`}>{value || "请选择日期"}</View>
      </Picker>
    </View>
  );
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
        <Text className="log-time">{log.date} {log.time}</Text>
      </View>
      <View className="log-record">
        <Text className="log-event">{log.event}</Text>
        <Text className="log-module">{log.module}</Text>
      </View>
      <Text className="log-summary">{log.summary}</Text>
      <Text className="log-integrity">{log.integrity}</Text>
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
