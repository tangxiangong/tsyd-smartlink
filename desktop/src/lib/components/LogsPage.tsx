import { logRuntime, logError } from "$lib/runtime-log";
import DesktopDialog from "./DesktopDialog";
import { INJECTION_LOG_CODES, INJECTION_LOG_MODULES, injectionLogEvent } from "$lib/injection-log";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { save } from "@tauri-apps/plugin-dialog";
import {
  buttonBase,
  eyebrow,
  fieldLabel,
  fieldLabelText,
  inputBase,
  pageHeading,
  pageShell,
  primaryButton,
  selectBase,
  softSurface,
  surface,
} from "$lib/ui";
import { logLevelClass } from "$lib/format";
import { describeCprLog, logModuleLabel, SUPPORTED_CPR_LOG_CODES } from "$lib/cpr-log-i18n";
import { INFUSION_STORED_ACTION_NAMES, SUPPORTED_INFUSION_STORED_LOG_CODES, infusionAlarmName } from "$lib/infusion-protocol";
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { DEFAULT_LOG_PAGE_SIZE, paginateLogs, paginationItems } from "$lib/log-view";
import { formatLogTimestamp, machineLogMatchesKeyword } from "$lib/historical-logs";
import {
  clearLogExportCheckpoint,
  estimateLogExportRemainingSeconds,
  loadLogExportCheckpoint,
  logExportDeviceKey,
  saveLogExportCheckpoint,
  type LogExportCheckpoint,
} from "$lib/log-export-checkpoint";
import {
  abortMachineLogExport,
  appendMachineLogExport,
  exportMachineLogs,
  finishMachineLogExport,
  recordUiErrorDiagnosticEvent,
  startMachineLogExport,
  truncateMachineLogExport,
  type ExportProgress,
  type LogExportContext,
  type LogExportFormat,
} from "$lib/tauri-commands";
import { rawErrorText, userFacingErrorText } from "$lib/user-facing-error";
import type { HistoryCursor, HistoryFilters, LogLevel, LogStorageInfo, MachineLog } from "$lib/types";
import DateField from "./DateField";
import AppIcon from "./AppIcon";
import IconLabel from "./IconLabel";
import LogRefreshButton from "./LogRefreshButton";
import LogStorageBar from "./LogStorageBar";

type LevelFilter = LogLevel | "all";
type ExportControl = "run" | "pause" | "cancel";

type Props = {
  logs: MachineLog[];
  storage?: LogStorageInfo | null;
  storageStatus?: LogStorageStatus;
  storageError?: string | null;
  onRefreshStorage?: () => void;
  onRefreshHistory?: (filters: HistoryFilters) => void | Promise<void>;
  showHeading?: boolean;
  showStorage?: boolean;
  showFilters?: boolean;
  exportOnly?: boolean;
  active?: boolean;
  exportAvailable?: boolean;
  exportContext?: LogExportContext;
  remoteHistory?: {
    page: number; queryingPage: number; totalPages: number | null; totalRecords: number | null; counting: boolean;
    hasPrevious: boolean; hasNext: boolean; loading: boolean;
    error: string | null;
    onQuery: (filters: HistoryFilters, action: "reset" | "next" | "previous" | number) => void | Promise<void>;
    loadExportPage: (
      filters: HistoryFilters,
      cursor: HistoryCursor | null,
      locale: "zh-CN" | "en",
    ) => Promise<{ logs: MachineLog[]; nextCursor: HistoryCursor | null; scannedRecords: number }>;
  };
};

export default function LogsPage({
  logs,
  storage = null,
  storageStatus = "ready",
  storageError = null,
  onRefreshStorage,
  onRefreshHistory,
  showHeading = true,
  showStorage = true,
  showFilters = true,
  exportOnly = false,
  active = true,
  exportAvailable = true,
  exportContext,
  remoteHistory,
}: Props) {
  const { locale, t } = useI18n();
  const filtersId = useId();
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [exportPath, setExportPath] = useState("");
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<LocalizedText | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [showExportNotice, setShowExportNotice] = useState(false);
  const [exportFormatOpen, setExportFormatOpen] = useState(false);
  const [exportCheckpoint, setExportCheckpoint] = useState<LogExportCheckpoint | null>(null);
  const [exportEtaSeconds, setExportEtaSeconds] = useState<number | null>(null);
  const [exportMinimized, setExportMinimized] = useState(false);
  const [exportOverlayHost, setExportOverlayHost] = useState<HTMLElement | null>(null);

  const exportNoticeTimerRef = useRef<number | null>(null);
  const exportControlRef = useRef<ExportControl>("run");
  const exportRunRef = useRef(false);
  const exportActiveStartedAtRef = useRef<number | null>(null);
  const listStartRef = useRef<HTMLDivElement | null>(null);
  const remoteQueryRef = useRef(remoteHistory?.onQuery);
  remoteQueryRef.current = remoteHistory?.onQuery;

  useEffect(() => {
    setExportOverlayHost(document.getElementById("global-export-overlays"));
  }, []);

  const injectionProfile = exportContext?.profileId === 3;
  const infusionProfile = exportContext?.profileId === 2;
  const moduleOptions = useMemo(
    () => injectionProfile ? INJECTION_LOG_MODULES.map((name, i) => [String(i + 1), name] as const) : infusionProfile
      ? [["1", "输液操作"], ["2", "输液报警"]] as const
      : Array.from({ length: 7 }, (_, index) => [String(index + 1), logModuleLabel(index + 1, locale)] as const),
    [injectionProfile, infusionProfile, locale],
  );
  const currentExportDeviceKey = useMemo(
    () => exportContext ? logExportDeviceKey(exportContext) : null,
    [exportContext],
  );
  const hasResumableExport = exportCheckpoint !== null;
  const exportLocked = isExporting || hasResumableExport;
  const eventOptions = useMemo(() => {
    const catalog = injectionProfile ? INJECTION_LOG_CODES : infusionProfile
      ? SUPPORTED_INFUSION_STORED_LOG_CODES
      : SUPPORTED_CPR_LOG_CODES;
    return catalog
      .filter((code) => moduleFilter === "all" || (code >> 8) === Number(moduleFilter))
      .map((code) => [
        String(code),
        injectionProfile ? injectionLogEvent(code) : infusionProfile
          ? (code >> 8) === 1
            ? INFUSION_STORED_ACTION_NAMES[code & 0xff]
            : infusionAlarmName(code & 0xff)
          : describeCprLog(code, 0, 0, locale).event,
      ] as const);
  }, [injectionProfile, infusionProfile, locale, moduleFilter]);
  const normalizedQuery = query.trim().toLowerCase();
  const historyFilters = useMemo<HistoryFilters>(() => exportOnly ? { query: "", startDate: "", endDate: "", level: "all" } : ({
    query: normalizedQuery,
    startDate,
    endDate,
    level: levelFilter,
    moduleId: moduleFilter === "all" ? undefined : Number(moduleFilter),
    eventCode: eventFilter === "all" ? undefined : Number(eventFilter),
  }), [exportOnly, normalizedQuery, startDate, endDate, levelFilter, moduleFilter, eventFilter]);
  const activeFilterCount = [
    normalizedQuery,
    startDate,
    endDate,
    levelFilter !== "all",
    moduleFilter !== "all",
    eventFilter !== "all",
  ].filter(Boolean).length;
  const filteredLogs = useMemo(
    () => remoteHistory ? logs :
      logs.filter((log) => {
        return (
          machineLogMatchesKeyword(log, normalizedQuery) &&
          (!startDate || log.date >= startDate) &&
          (!endDate || log.date <= endDate) &&
          (levelFilter === "all" || log.level === levelFilter) &&
          (moduleFilter === "all" || ((log.deviceEvent?.code ?? 0) >> 8) === Number(moduleFilter)) &&
          (eventFilter === "all" || log.deviceEvent?.code === Number(eventFilter))
        );
      }),
    [logs, normalizedQuery, startDate, endDate, levelFilter, moduleFilter, eventFilter, remoteHistory],
  );
  const logPage = useMemo(
    () => paginateLogs(filteredLogs, currentPage),
    [filteredLogs, currentPage],
  );
  const visibleLogs = logPage.items;
  const pageItems = useMemo(
    () => paginationItems(logPage.page, logPage.totalPages),
    [logPage.page, logPage.totalPages],
  );
  const remotePageItems = useMemo(
    () => remoteHistory?.totalPages == null
      ? []
      : paginationItems(remoteHistory.page, remoteHistory.totalPages),
    [remoteHistory?.page, remoteHistory?.totalPages],
  );

  useEffect(() => {
    if (exportOnly || !remoteHistory || !active || exportLocked) return;
    const timer = window.setTimeout(() => void remoteQueryRef.current?.(historyFilters, "reset"), 250);
    return () => window.clearTimeout(timer);
  }, [historyFilters, locale, active, exportLocked, exportOnly, Boolean(remoteHistory)]);

  const historyQueryText = remoteHistory
    ? t("logs.historyPageQuerying", {
        page: remoteHistory.queryingPage,
      })
    : "";

  function exportProgressText(progress: ExportProgress) {
    if (progress.phase === "finished") return t("logs.exportFinishedCount", { total: progress.total });
    if (progress.phase === "pausing") return t("logs.exportPausing");
    if (progress.phase === "paused") return t("logs.exportPaused");
    if (progress.phase === "interrupted") return t("logs.exportInterrupted");
    if (progress.phase === "canceling") return t("logs.exportCanceling");
    if (progress.phase === "finishing") return t("logs.exportFinishing");
    if (progress.phase === "querying" && progress.total <= 0) {
      return t("logs.exportQueryingUnknown", { scanned: progress.written });
    }
    if (progress.phase === "querying") return t("logs.exportQuerying", {
      scanned: progress.written,
      total: progress.total,
      percent: progress.percent,
    });
    if (progress.phase === "streaming") return progress.total > 0
      ? t("logs.exportStreaming", {
          matched: progress.matched ?? 0,
          percent: progress.percent,
        })
      : t("logs.exportStreamingUnknown", {
          matched: progress.matched ?? 0,
        });
    if (progress.phase === "preparing") return t("logs.exportPreparing");
    if (progress.phase === "writing" && progress.total <= 0) {
      return t("logs.exportWritingCount", { written: progress.written });
    }
    return t("logs.exportWriting", {
      written: progress.written,
      total: progress.total,
      percent: progress.percent,
    });
  }

  const exportStatusText = exportProgress ? exportProgressText(exportProgress) : t("logs.exportWaiting");
  const exportEtaText = exportProgress && !["finishing", "finished"].includes(exportProgress.phase)
    ? exportEtaSeconds === null
      ? t("logs.exportEtaEstimating")
      : t("logs.exportEta", { time: formatRemainingTime(exportEtaSeconds, locale) })
    : "";
  const exportErrorText = exportError ? resolveLocalizedText(locale, exportError) : "";
  const exportNoticeTitle = exportError
    ? t("logs.exportFailed")
    : exportProgress?.phase === "finished"
      ? t("logs.exportFinished")
      : t("logs.export");
  const exportProgressDeterminate = exportProgress
    ? exportProgress.total > 0
    : false;

  function levelBadge(level: LogLevel) {
    return `badge badge-soft badge-sm min-w-[3.4rem] justify-center font-bold ${logLevelClass(level)}`;
  }

  function levelLabel(level: LogLevel) {
    if (level === "INFO") return t("logs.levelInfo");
    if (level === "WARN") return t("logs.levelWarn");
    if (level === "ERROR") return t("logs.levelError");
    return t("logs.levelDebug");
  }

  function defaultExportName(format: LogExportFormat) {
    const start = startDate.replaceAll("-", "");
    const end = endDate.replaceAll("-", "");
    if (!start && !end) return `tsyd-smartlink-logs-latest.${format}`;
    return start === end
      ? `tsyd-smartlink-logs-${start}.${format}`
      : `tsyd-smartlink-logs-${start || "start"}-${end || "end"}.${format}`;
  }

  function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path;
  }

  function clearFilters() {
    setQuery("");
    setStartDate("");
    setEndDate("");
    setLevelFilter("all");
    setModuleFilter("all");
    setEventFilter("all");
    setCurrentPage(1);
    setExportError(null);
  }

  function goToPage(page: number) {
    if (page === logPage.page || page < 1 || page > logPage.totalPages) return;
    setCurrentPage(page);
    window.requestAnimationFrame(() => {
      listStartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function clearExportNoticeTimer() {
    if (exportNoticeTimerRef.current === null) return;
    window.clearTimeout(exportNoticeTimerRef.current);
    exportNoticeTimerRef.current = null;
  }

  function scheduleExportNoticeHide() {
    clearExportNoticeTimer();
    exportNoticeTimerRef.current = window.setTimeout(() => {
      setShowExportNotice(false);
      exportNoticeTimerRef.current = null;
    }, 3200);
  }

  function checkpointProgress(
    checkpoint: LogExportCheckpoint,
    phase: ExportProgress["phase"],
  ): ExportProgress {
    return {
      phase,
      written: checkpoint.scanned,
      matched: checkpoint.matched,
      total: checkpoint.total,
      percent: checkpoint.total > 0
        ? Math.min(100, Math.round((checkpoint.scanned / checkpoint.total) * 100))
        : 0,
      path: checkpoint.path,
    };
  }

  function persistCheckpoint(checkpoint: LogExportCheckpoint): void {
    saveLogExportCheckpoint(checkpoint);
    setExportCheckpoint(checkpoint);
    setExportEtaSeconds(estimateLogExportRemainingSeconds(
      checkpoint.scanned,
      checkpoint.total,
      checkpoint.activeElapsedMs,
    ));
  }

  function stopActiveClock(checkpoint: LogExportCheckpoint): LogExportCheckpoint {
    const startedAt = exportActiveStartedAtRef.current;
    exportActiveStartedAtRef.current = null;
    if (startedAt === null) return checkpoint;
    return {
      ...checkpoint,
      activeElapsedMs: checkpoint.activeElapsedMs + Math.max(0, Date.now() - startedAt),
    };
  }

  function currentExportControl(): ExportControl {
    return exportControlRef.current;
  }

  function exportDiagnosticContext(checkpoint: LogExportCheckpoint) {
    return { operationId: checkpoint.operationId, deviceId: checkpoint.deviceKey, transport: checkpoint.context.transport ?? undefined };
  }

  function exportDiagnostic(checkpoint: LogExportCheckpoint, phase: string, fields: Record<string, unknown> = {}) {
    logRuntime(`export.${phase}`, { format: checkpoint.format, scanned: checkpoint.scanned, matched: checkpoint.matched, elapsedMs: checkpoint.activeElapsedMs, ...fields }, exportDiagnosticContext(checkpoint));
  }

  async function cancelCheckpoint(checkpoint: LogExportCheckpoint): Promise<void> {
    await abortMachineLogExport(checkpoint.path, checkpoint.format, exportDiagnosticContext(checkpoint)).catch(error => logError("export.cleanup.failed", error, { operationId: checkpoint.operationId, deviceId: checkpoint.deviceKey }));
    exportDiagnostic(checkpoint, "cancelled");
    clearLogExportCheckpoint(checkpoint.deviceKey);
    setExportCheckpoint(null);
    setExportProgress(null);
    setExportEtaSeconds(null);
    setExportPath("");
    setExportError(null);
    setIsExporting(false);
    setShowExportNotice(false);
  }

  async function runRemoteExport(initialCheckpoint: LogExportCheckpoint): Promise<void> {
    if (!remoteHistory || exportRunRef.current) return;
    exportRunRef.current = true;
    exportControlRef.current = "run";
    exportActiveStartedAtRef.current = Date.now();
    setIsExporting(true);
    setExportError(null);
    setExportPath(initialCheckpoint.path);
    setShowExportNotice(true);
    clearExportNoticeTimer();

    let checkpoint: LogExportCheckpoint = { ...initialCheckpoint, operationId: initialCheckpoint.operationId ?? crypto.randomUUID(), status: "running" };
    exportDiagnostic(checkpoint, initialCheckpoint.status === "running" && initialCheckpoint.scanned === 0 ? "started" : "resumed");
    let stage: "reading" | "writing" | "finishing" = "reading";
    try {
      if (!checkpoint.readComplete) {
        stage = "writing";
        await truncateMachineLogExport(
          checkpoint.path,
          checkpoint.format,
          checkpoint.committedBytes,
          exportDiagnosticContext(checkpoint),
        );
      }
      persistCheckpoint(checkpoint);
      setExportProgress(checkpointProgress(checkpoint, "streaming"));

      while (!checkpoint.readComplete) {
        if (currentExportControl() === "cancel") {
          await cancelCheckpoint(checkpoint);
          return;
        }
        if (currentExportControl() === "pause") {
          checkpoint = { ...stopActiveClock(checkpoint), status: "paused" };
          exportDiagnostic(checkpoint, "paused");
          persistCheckpoint(checkpoint);
          setExportProgress(checkpointProgress(checkpoint, "paused"));
          setIsExporting(false);
          return;
        }

        stage = "reading";
        const page = await remoteHistory.loadExportPage(
          checkpoint.filters,
          checkpoint.cursor,
          checkpoint.locale,
        );

        // Pause/cancel at the last committed cursor. The just-read page is
        // deliberately fetched again on resume so file and cursor stay atomic.
        if (currentExportControl() !== "run") continue;

        stage = "writing";
        let committedBytes = checkpoint.committedBytes;
        if (page.logs.length > 0) {
          committedBytes = await appendMachineLogExport(
            checkpoint.path,
            page.logs,
            checkpoint.locale,
            checkpoint.format,
            checkpoint.context,
            exportDiagnosticContext(checkpoint),
          );
        }

        checkpoint = {
          ...stopActiveClock(checkpoint),
          cursor: page.nextCursor,
          committedBytes,
          readComplete: page.nextCursor === null,
          scanned: checkpoint.scanned + page.scannedRecords,
          matched: checkpoint.matched + page.logs.length,
          status: "running",
        };
        exportActiveStartedAtRef.current = Date.now();
        persistCheckpoint(checkpoint);
        setExportProgress(checkpointProgress(checkpoint, "streaming"));

      }

      if (currentExportControl() === "cancel") {
        await cancelCheckpoint(checkpoint);
        return;
      }
      if (currentExportControl() === "pause") {
        checkpoint = { ...stopActiveClock(checkpoint), status: "paused" };
          exportDiagnostic(checkpoint, "paused");
        persistCheckpoint(checkpoint);
        setExportProgress(checkpointProgress(checkpoint, "paused"));
        setIsExporting(false);
        return;
      }

      exportActiveStartedAtRef.current = null;
      if (checkpoint.matched === 0) {
        await cancelCheckpoint(checkpoint);
        setExportError({ key: "logs.exportNoRecords" });
        setShowExportNotice(true);
        return;
      }

      stage = "finishing";
      setExportProgress(checkpointProgress(checkpoint, "finishing"));
      await finishMachineLogExport(checkpoint.path, checkpoint.matched, checkpoint.format, exportDiagnosticContext(checkpoint));
      if (currentExportControl() === "cancel") {
        await cancelCheckpoint(checkpoint);
        return;
      }
      exportDiagnostic(stopActiveClock(checkpoint), "succeeded");
      clearLogExportCheckpoint(checkpoint.deviceKey);
      setExportCheckpoint(null);
      setExportEtaSeconds(0);
      setExportProgress({
        phase: "finished",
        written: checkpoint.matched,
        total: checkpoint.matched,
        percent: 100,
        path: checkpoint.path,
      });
      setIsExporting(false);
      scheduleExportNoticeHide();
      return;
    } catch (error) {
      checkpoint = stopActiveClock(checkpoint);
      logError("export.failed", error, { operationId: checkpoint.operationId, deviceId: checkpoint.deviceKey });
      exportDiagnostic(checkpoint, "stopped", { stage });
      if (stage === "reading") {
        if (isNonResumableHistoryCursorError(error)) {
          await abortMachineLogExport(checkpoint.path, checkpoint.format, exportDiagnosticContext(checkpoint)).catch(() => undefined);
          clearLogExportCheckpoint(checkpoint.deviceKey);
          setExportCheckpoint(null);
          setExportError({ key: "logs.exportHistoryChanged" });
          setIsExporting(false);
          setShowExportNotice(true);
          return;
        }
        checkpoint = { ...checkpoint, status: "interrupted" };
        exportDiagnostic(checkpoint, "interrupted", { stage });
        try {
          persistCheckpoint(checkpoint);
          setExportProgress(checkpointProgress(checkpoint, "interrupted"));
          setExportError(null);
        } catch (checkpointError) {
          logError("export.checkpoint.failed", checkpointError, { operationId: checkpoint.operationId, deviceId: checkpoint.deviceKey });
          await abortMachineLogExport(checkpoint.path, checkpoint.format, exportDiagnosticContext(checkpoint)).catch(() => undefined);
          clearLogExportCheckpoint(checkpoint.deviceKey);
          setExportCheckpoint(null);
          setExportError(userFacingErrorText(locale, checkpointError, "logExport"));
        }
      } else {
        await abortMachineLogExport(checkpoint.path, checkpoint.format, exportDiagnosticContext(checkpoint)).catch(() => undefined);
        clearLogExportCheckpoint(checkpoint.deviceKey);
        setExportCheckpoint(null);
        setExportError(userFacingErrorText(locale, error, "logExport"));
      }
      setIsExporting(false);
      setShowExportNotice(true);
    } finally {
      exportRunRef.current = false;
      exportActiveStartedAtRef.current = null;
    }
  }

  function pauseExport(): void {
    if (!exportRunRef.current) return;
    exportControlRef.current = "pause";
    if (exportProgress) setExportProgress({ ...exportProgress, phase: "pausing" });
  }

  async function cancelExport(): Promise<void> {
    if (!exportCheckpoint) return;
    if (exportRunRef.current) {
      exportControlRef.current = "cancel";
      if (exportProgress) setExportProgress({ ...exportProgress, phase: "canceling" });
      return;
    }
    await cancelCheckpoint(exportCheckpoint);
  }

  function resumeExport(): void {
    if (!exportCheckpoint || !remoteHistory || !exportAvailable) return;
    void runRemoteExport(exportCheckpoint);
  }

  async function exportLogs(format: LogExportFormat) {
    setExportError(null);
    let uncheckpointedRemotePath: string | null = null;
    const context = { operationId: crypto.randomUUID(), deviceId: exportContext ? logExportDeviceKey(exportContext) : undefined };
    const started = performance.now();

    try {
      const selectedPath = await save({
        defaultPath: defaultExportName(format),
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });

      if (!selectedPath) { logRuntime("export.dialog.cancelled", { format }, context); return; }

      setExportPath(selectedPath);
      setExportMinimized(false);
      setIsExporting(true);
      setShowExportNotice(true);
      clearExportNoticeTimer();
      setExportProgress({
        phase: remoteHistory ? "querying" : "preparing",
        written: 0,
        total: remoteHistory ? storage?.totalRecords ?? 0 : filteredLogs.length,
        percent: 0,
        path: selectedPath,
      });

      if (remoteHistory) {
        if (!exportContext) throw new Error("日志导出缺少设备上下文");
        const committedBytes = await startMachineLogExport(selectedPath, locale, format, context);
        uncheckpointedRemotePath = selectedPath;
        const checkpoint: LogExportCheckpoint = {
          version: 1,
          operationId: context.operationId,
          deviceKey: logExportDeviceKey(exportContext),
          path: selectedPath,
          format,
          cursor: null,
          committedBytes,
          readComplete: false,
          scanned: 0,
          matched: 0,
          total: storage?.totalRecords ?? 0,
          activeElapsedMs: 0,
          filters: historyFilters,
          locale,
          context: exportContext,
          status: "running",
        };
        persistCheckpoint(checkpoint);
        uncheckpointedRemotePath = null;
        await runRemoteExport(checkpoint);
        return;
      }

      if (filteredLogs.length === 0) {
        setExportError({ key: "logs.exportNoRecords" });
        setIsExporting(false);
        return;
      }
      logRuntime("export.started", { format, records: filteredLogs.length }, context);
      await exportMachineLogs(selectedPath, filteredLogs, locale, format, exportContext, context);
      logRuntime("export.succeeded", { format, records: filteredLogs.length, elapsedMs: Math.round(performance.now() - started) }, context);
    } catch (error) {
      if (uncheckpointedRemotePath) {
        await abortMachineLogExport(uncheckpointedRemotePath, format).catch(() => undefined);
      }
      logError("export.failed", error, context);
      setExportError(userFacingErrorText(locale, error, "logExport"));
      setIsExporting(false);
      setShowExportNotice(true);
    }
  }

  useEffect(() => {
    if (!currentExportDeviceKey) {
      setExportCheckpoint(null);
      return;
    }
    const stored = loadLogExportCheckpoint(currentExportDeviceKey);
    if (!stored) return;
    const restored: LogExportCheckpoint = stored.status === "running"
      ? { ...stored, status: "interrupted" }
      : stored;
    if (restored !== stored) saveLogExportCheckpoint(restored);
    setExportCheckpoint(restored);
    setExportPath(restored.path);
    setExportProgress(checkpointProgress(
      restored,
      restored.status === "paused" ? "paused" : "interrupted",
    ));
    setExportEtaSeconds(estimateLogExportRemainingSeconds(
      restored.scanned,
      restored.total,
      restored.activeElapsedMs,
    ));
    setShowExportNotice(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentExportDeviceKey]);

  useEffect(() => {
    if (!isExporting) return;
    const timer = window.setInterval(() => {
      setExportEtaSeconds((current) => current === null ? null : Math.max(0, current - 1));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [isExporting]);

  useEffect(() => {
    let unlistenProgress: (() => void) | null = null;
    let disposed = false;

    (async () => {
      try {
        const unlisten = await listen<ExportProgress>("log-export-progress", (event) => {
          setExportProgress(event.payload);
          setExportPath(event.payload.path);
          if (event.payload.phase === "finished") {
            setIsExporting(false);
            setShowExportNotice(true);
            scheduleExportNoticeHide();
          }
        });
        if (disposed) unlisten();
        else unlistenProgress = unlisten;
      } catch (error) {
        void recordUiErrorDiagnosticEvent("logExport", error);

      }
    })();

    return () => {
      disposed = true;
      clearExportNoticeTimer();
      unlistenProgress?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (currentPage !== logPage.page) setCurrentPage(logPage.page);
  }, [currentPage, logPage.page]);

  return (
    <section className={`liquid-logs-page ${pageShell}`} aria-label={t("logs.title")}>
      {showHeading && (
        <div className={pageHeading}>
          <div>
            <p className={eyebrow}>{t("logs.title")}</p>
          </div>
        </div>
      )}

      {showStorage && (
        <LogStorageBar
          storage={storage}
          status={storageStatus}
          error={storageError}
          onRefresh={onRefreshStorage}
          profileId={exportContext?.profileId ?? undefined}
        />
      )}

      {showFilters && !exportOnly && (
      <section className={`grid gap-3 p-3.5 sm:p-4 ${softSurface}`} aria-label={t("logs.filters")}>
        <div className={`flex min-h-8 items-center justify-between gap-3 ${filtersOpen ? "border-b border-base-300/70 pb-3" : ""}`}>
          <button
            className="flex min-h-8 min-w-0 flex-1 items-center gap-2.5 text-left"
            type="button"
            aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? filtersId : undefined}
            aria-label={t("logs.filters")}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <span className="grid size-8 place-items-center rounded-xl bg-primary/10 text-primary">
              <AppIcon name="sliders" className="size-4" />
            </span>
            <strong className="text-sm font-extrabold text-base-content">{t("logs.filters")}</strong>
            {activeFilterCount > 0 && (
              <span className="badge badge-primary badge-sm font-bold">
                {t("logs.activeFilterCount", { count: activeFilterCount })}
              </span>
            )}
            <span className={`ml-auto text-base-content/45 transition-transform ${filtersOpen ? "rotate-180" : ""}`} aria-hidden="true">⌄</span>
          </button>
          <button
            className="btn btn-ghost btn-sm min-h-8 px-2.5 text-xs font-bold text-base-content/60"
            type="button"
            disabled={exportLocked || activeFilterCount === 0}
            onClick={clearFilters}
          >
            <IconLabel icon="refresh" label={t("logs.clearFilters")} />
          </button>
        </div>

        {filtersOpen && (
        <div id={filtersId} className="grid grid-cols-12 items-end gap-3">
          <label className={`${fieldLabel} col-span-12 md:col-span-4 xl:col-span-2`}>
            <span className={fieldLabelText}>{t("logs.keyword")}</span>
            <span className="relative block">
              <AppIcon name="search" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-base-content/35" />
              <input
                className={`liquid-filter-input ${inputBase} pl-9`}
                type="search"
                value={query}
                disabled={exportLocked}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder={t("logs.search")}
                aria-label={t("logs.keywordAria")}
              />
            </span>
          </label>

        <DateField
          className="col-span-6 md:col-span-4 xl:col-span-2"
          label={t("logs.startDate")}
          ariaLabel={t("logs.startDateAria")}
          value={startDate}
          disabled={exportLocked}
          onChange={(value) => {
            setStartDate(value);
            setCurrentPage(1);
          }}
        />

        <DateField
          className="col-span-6 md:col-span-4 xl:col-span-2"
          label={t("logs.endDate")}
          ariaLabel={t("logs.endDateAria")}
          value={endDate}
          disabled={exportLocked}
          onChange={(value) => {
            setEndDate(value);
            setCurrentPage(1);
          }}
        />

        <label className={`${fieldLabel} col-span-6 md:col-span-4 xl:col-span-2`}>
          <span className={fieldLabelText}>{t("logs.level")}</span>
          <select
            className={`liquid-filter-select ${selectBase}`}
            value={levelFilter}
            disabled={exportLocked}
            onChange={(e) => {
              setLevelFilter(e.target.value as LevelFilter);
              setCurrentPage(1);
            }}
            aria-label={t("logs.levelAria")}
          >
            <option value="all">{t("logs.allLevels")}</option>
            <option value="INFO">{t("logs.levelInfo")}</option>
            <option value="WARN">{t("logs.levelWarn")}</option>
            <option value="ERROR">{t("logs.levelError")}</option>
            <option value="DEBUG">{t("logs.levelDebug")}</option>
          </select>
        </label>

        <label className={`${fieldLabel} col-span-6 md:col-span-4 xl:col-span-2`}>
          <span className={fieldLabelText}>{t("logs.module")}</span>
          <select
            className={`liquid-filter-select ${selectBase}`}
            value={moduleFilter}
            disabled={exportLocked}
            onChange={(e) => {
              const nextModule = e.target.value;
              setModuleFilter(nextModule);
              if (eventFilter !== "all" && nextModule !== "all"
                  && (Number(eventFilter) >> 8) !== Number(nextModule)) {
                setEventFilter("all");
              }
              setCurrentPage(1);
            }}
            aria-label={t("logs.moduleAria")}
          >
            <option value="all">{t("logs.allModules")}</option>
            {moduleOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>

        <label className={`${fieldLabel} col-span-12 md:col-span-4 xl:col-span-2`}>
          <span className={fieldLabelText}>{t("logs.event")}</span>
          <select
            className={`liquid-filter-select ${selectBase}`}
            value={eventFilter}
            disabled={exportLocked}
            onChange={(e) => {
              setEventFilter(e.target.value);
              setCurrentPage(1);
            }}
            aria-label={t("logs.eventAria")}
          >
            <option value="all">{t("logs.allEvents")}</option>
            {eventOptions.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        </div>
        )}
      </section>
      )}

      <div ref={listStartRef} className="liquid-surface flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 px-3.5 py-2.5">
        <span className="text-xs font-semibold text-base-content/60">
          {exportOnly ? t("logs.recordCount", { count: storage?.totalRecords ?? "--" }) : remoteHistory
            ? remoteHistory.totalRecords === null
              ? t("logs.remotePageRecordCount", { page: remoteHistory.page, count: filteredLogs.length })
              : remoteHistory.totalRecords === 0
                ? t("logs.recordCount", { count: 0 })
                : filteredLogs.length === 0
                  ? t("logs.recordCount", { count: remoteHistory.totalRecords })
                  : t("logs.pageRecordCount", {
                      start: (remoteHistory.page - 1) * DEFAULT_LOG_PAGE_SIZE + 1,
                      end: (remoteHistory.page - 1) * DEFAULT_LOG_PAGE_SIZE + filteredLogs.length,
                      total: remoteHistory.totalRecords,
                    })
            : filteredLogs.length === 0
            ? t("logs.recordCount", { count: 0 })
            : t("logs.pageRecordCount", {
                start: logPage.startIndex,
                end: logPage.endIndex,
                total: logPage.totalItems,
              })}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {!exportOnly && remoteHistory && onRefreshHistory && (
            <LogRefreshButton
              loading={remoteHistory.loading}
              disabled={exportLocked || remoteHistory.loading || remoteHistory.counting}
              onClick={() => {
                void onRefreshHistory(historyFilters);
              }}
            />
          )}
          <button
            className={`${buttonBase} ${primaryButton} shrink-0`}
            type="button"
            aria-busy={isExporting}
            disabled={exportLocked || remoteHistory?.counting}
            onClick={() => setExportFormatOpen(true)}
          >
            {isExporting && <span className="loading loading-spinner loading-sm" />}
            <IconLabel icon="file-down" label={exportLocked ? t("logs.exportingAction") : exportOnly ? (locale === "zh-CN" ? "全量导出" : "Export all") : t("logs.exportAction")} />
          </button>
        </div>
      </div>

      {!exportOnly && <>
      {remoteHistory?.error && (
        <div className="liquid-error-banner alert text-sm text-error">
          {userFacingErrorText(locale, remoteHistory.error, "logHistory")}
        </div>
      )}
      {remoteHistory?.loading && (
        <div className="grid gap-2 rounded-box border border-info/25 bg-info/10 px-4 py-3 text-sm text-info">
          <span className="font-semibold">{historyQueryText}</span>
          <progress
            className="progress progress-info w-full"
            max="100"
          />
        </div>
      )}
      {remoteHistory?.counting && !remoteHistory.loading && (
        <div className="flex items-center gap-2 rounded-box border border-primary/20 bg-primary/8 px-4 py-2.5 text-xs font-semibold text-primary">
          <span className="loading loading-spinner loading-xs" />
          {t("logs.countingFilteredPages")}
        </div>
      )}

      {filteredLogs.length === 0 ? (
        <section className={`grid min-h-72 place-content-center gap-2.5 p-4 text-center text-base-content/55 ${surface}`} aria-label={t("logs.eventList")}>
          <IconLabel
            icon="search"
            label={t(showFilters ? "logs.noMatches" : "logs.noRecords")}
            size={20}
          />
        </section>
      ) : (
        <>
          {/* Desktop / tablet: dense table */}
          <section className={`hidden min-h-[19rem] overflow-x-auto md:block ${surface}`} aria-label={t("logs.eventList")}>
            <table className="table table-pin-rows" aria-label={t("logs.eventView")}>
              <thead>
                <tr className="bg-base-200 text-xs font-bold text-base-content/60">
                  <th className="w-[11.5rem] text-left">{t("logs.time")}</th>
                  <th className="w-16 text-left">{t("logs.level")}</th>
                  <th className="w-[12rem] text-left">{t("logs.record")}</th>
                  <th className="text-left">{t("logs.summary")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-primary/8">
                    <td className="whitespace-nowrap text-sm font-semibold tabular-nums text-base-content/65">{formatLogTimestamp(log)}</td>
                    <td>
                      <span className={levelBadge(log.level)}>{levelLabel(log.level)}</span>
                    </td>
                    <td className="text-sm">
                      <strong className="block truncate font-bold">{log.event}</strong>
                      <span className="block truncate text-xs font-medium text-base-content/50">{log.module}</span>
                    </td>
                    <td className="text-sm font-normal">{log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Mobile: stacked cards (no horizontal scroll on small screens) */}
          <ul className="grid gap-2 md:hidden" aria-label={t("logs.eventList")}>
            {visibleLogs.map((log) => (
              <li key={log.id} className={`grid gap-1.5 p-3 ${surface}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={levelBadge(log.level)}>{levelLabel(log.level)}</span>
                  <time className="whitespace-nowrap text-xs font-semibold tabular-nums text-base-content/60">{formatLogTimestamp(log)}</time>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
                  <span>{log.event}</span>
                  <span className="text-xs font-medium text-base-content/50">{log.module}</span>
                </div>
                <p className="m-0 text-sm font-normal text-base-content/80">{log.summary}</p>
              </li>
            ))}
          </ul>

          {!remoteHistory && logPage.totalPages > 1 && (
            <nav
              className="liquid-surface flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 px-3 py-2.5"
              aria-label={t("logs.pagination")}
            >
              <span className="text-xs font-semibold tabular-nums text-base-content/55">
                {t("logs.pageStatus", { page: logPage.page, total: logPage.totalPages })}
              </span>
              <div className="join" role="group" aria-label={t("logs.pagination")}>
                <button
                  className="btn join-item btn-sm min-w-9 font-bold"
                  type="button"
                  disabled={logPage.page === 1}
                  onClick={() => goToPage(logPage.page - 1)}
                  aria-label={t("logs.previousPage")}
                  title={t("logs.previousPage")}
                >
                  ‹
                </button>
                {pageItems.map((item) =>
                  typeof item === "number" ? (
                    <button
                      key={item}
                      className={`btn join-item btn-sm min-w-9 font-bold ${item === logPage.page ? "btn-primary" : "bg-base-100"}`}
                      type="button"
                      onClick={() => goToPage(item)}
                      aria-current={item === logPage.page ? "page" : undefined}
                      aria-label={t("logs.pageNumber", { page: item })}
                    >
                      {item}
                    </button>
                  ) : (
                    <span
                      key={item}
                      className="join-item grid min-w-8 place-content-center bg-base-100 px-1 text-sm font-bold text-base-content/35"
                      aria-hidden="true"
                    >
                      …
                    </span>
                  ),
                )}
                <button
                  className="btn join-item btn-sm min-w-9 font-bold"
                  type="button"
                  disabled={logPage.page === logPage.totalPages}
                  onClick={() => goToPage(logPage.page + 1)}
                  aria-label={t("logs.nextPage")}
                  title={t("logs.nextPage")}
                >
                  ›
                </button>
              </div>
            </nav>
          )}
        </>
      )}

      {remoteHistory && (
        <nav className="liquid-surface flex items-center justify-between rounded-box border border-base-300 px-3 py-2.5" aria-label={t("logs.pagination")}>
          <span className="text-xs font-semibold tabular-nums text-base-content/55">
            {remoteHistory.totalPages === null
              ? t("logs.pageStatusCounting", { page: remoteHistory.page })
              : t("logs.pageStatus", { page: remoteHistory.page, total: remoteHistory.totalPages })}
          </span>
          <div className="liquid-pagination join" role="group" aria-label={t("logs.pagination")}>
            <button className="btn join-item btn-sm min-w-9" disabled={!remoteHistory.hasPrevious || remoteHistory.loading || remoteHistory.counting || exportLocked} onClick={() => void remoteHistory.onQuery(historyFilters, "previous")} aria-label={t("logs.previousPage")} title={t("logs.previousPage")}>‹</button>
            {remotePageItems.map((item) =>
              typeof item === "number" ? (
                <button
                  key={item}
                  className={`btn join-item btn-sm min-w-9 font-bold ${item === remoteHistory.page ? "liquid-pagination-active text-primary" : "liquid-pagination-button"}`}
                  type="button"
                  disabled={remoteHistory.loading || remoteHistory.counting || exportLocked}
                  onClick={() => void remoteHistory.onQuery(historyFilters, item)}
                  aria-current={item === remoteHistory.page ? "page" : undefined}
                  aria-label={t("logs.pageNumber", { page: item })}
                >
                  {item}
                </button>
              ) : (
                <span key={item} className="liquid-pagination-button join-item grid min-w-8 place-content-center px-1 text-sm font-bold text-base-content/40" aria-hidden="true">…</span>
              ),
            )}
            <button className="btn join-item btn-sm min-w-9" disabled={!remoteHistory.hasNext || remoteHistory.loading || remoteHistory.counting || exportLocked} onClick={() => void remoteHistory.onQuery(historyFilters, "next")} aria-label={t("logs.nextPage")} title={t("logs.nextPage")}>›</button>
          </div>
        </nav>
      )}

      </>}

      {exportOverlayHost && showExportNotice && (exportProgress || exportError) && createPortal(
        exportMinimized ? (
          <button
            className={`liquid-export-panel pointer-events-auto flex min-h-12 w-[min(18rem,calc(100vw-1.5rem))] items-center gap-2.5 rounded-full border border-base-300 bg-base-100 px-3 py-2 text-left shadow-xl transition hover:-translate-y-0.5 hover:border-primary/40`}
            type="button"
            aria-label={t("logs.exportExpandAction")}
            title={t("logs.exportExpandAction")}
            onClick={() => setExportMinimized(false)}
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/12 text-primary">
              {isExporting ? <span className="loading loading-spinner loading-sm" /> : <AppIcon name="file-down" className="size-4" />}
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block truncate text-xs font-extrabold text-base-content">{exportNoticeTitle}</strong>
              <span className="block truncate text-[0.68rem] font-semibold tabular-nums text-base-content/55">
                {exportProgressDeterminate && exportProgress
                  ? `${exportProgress.percent}% · ${exportProgress.phase === "streaming" ? t("logs.exportingAction") : exportStatusText}`
                  : exportStatusText}
                {!exportError && exportEtaText ? ` · ${exportEtaText}` : ""}
              </span>
            </span>
            <span className="text-xs font-black text-primary" aria-hidden="true">⌃</span>
          </button>
        ) : (
          <section className={`liquid-export-panel pointer-events-auto grid w-[min(21rem,calc(100vw-1.5rem))] gap-2 overflow-hidden border-l-4 border-l-primary p-3.5 shadow-xl ${surface}`} aria-live="polite" aria-label={t("logs.export")}>
            <div className="flex min-w-0 items-center gap-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary">
                <AppIcon name="file-down" className="size-4" />
              </span>
              <strong className="min-w-0 flex-1 truncate text-sm font-extrabold text-base-content">{exportNoticeTitle}</strong>
              {exportProgressDeterminate && exportProgress && <span className="shrink-0 text-sm font-extrabold tabular-nums text-primary">{exportProgress.percent}%</span>}
              <button
                className="btn btn-ghost btn-xs btn-circle shrink-0 text-base-content/55"
                type="button"
                aria-label={t("logs.exportMinimizeAction")}
                title={t("logs.exportMinimizeAction")}
                onClick={() => setExportMinimized(true)}
              >
                <span className="-translate-y-0.5 text-lg leading-none" aria-hidden="true">–</span>
              </button>
            </div>
            {exportProgress && (
              <progress
                aria-label={t("logs.export")}
                className="progress progress-primary h-1.5 w-full"
                value={exportProgressDeterminate ? exportProgress.percent : undefined}
                max="100"
              />
            )}
            {exportPath && (
              <span className="truncate text-xs font-medium text-base-content/60" title={exportPath}>
                {fileName(exportPath)}
              </span>
            )}
            <span className={`truncate text-xs font-medium ${exportError ? "text-error" : "text-base-content/70"}`}>
              {exportErrorText || exportStatusText}
            </span>
            {!exportError && exportEtaText && (
              <span className="truncate text-xs font-semibold tabular-nums text-base-content/55">
                {exportEtaText}
              </span>
            )}
            {exportCheckpoint && (
              <div className="mt-0.5 flex justify-end gap-2 border-t border-base-300/70 pt-2">
                {isExporting && exportProgress?.phase !== "finishing" && (
                  <button
                    className="btn btn-ghost btn-xs font-bold"
                    type="button"
                    disabled={exportProgress?.phase === "pausing" || exportProgress?.phase === "canceling"}
                    onClick={pauseExport}
                  >
                    {t("logs.exportPauseAction")}
                  </button>
                )}
                {!isExporting && (
                  <button className="btn btn-primary btn-xs font-bold" type="button" disabled={!exportAvailable} onClick={resumeExport}>
                    {t("logs.exportResumeAction")}
                  </button>
                )}
                <button
                  className="btn btn-ghost btn-xs font-bold text-error"
                  type="button"
                  disabled={exportProgress?.phase === "canceling"}
                  onClick={() => void cancelExport()}
                >
                  {t("logs.exportCancelAction")}
                </button>
              </div>
            )}
          </section>
        ),
        exportOverlayHost,
      )}

      {exportFormatOpen && (
        <DesktopDialog label={t("logs.exportFormatTitle")} onDismiss={() => setExportFormatOpen(false)}>
          <section className={`modal-box liquid-export-panel grid w-full max-w-sm gap-3 p-5 ${surface}`}>
            <div>
              <h2 id="log-export-format-title" className="m-0 text-lg font-extrabold">{t("logs.exportFormatTitle")}</h2>
              <p className="m-0 mt-1 text-sm text-base-content/55">
                {t(showFilters ? "logs.exportFormatHint" : "logs.exportAllFormatHint")}
              </p>
            </div>
            {(["csv", "txt", "xlsx"] as const).map((format) => (
              <button
                key={format}
                className={`${buttonBase} justify-between border border-base-300 bg-base-100`}
                type="button"
                onClick={() => {
                  setExportFormatOpen(false);
                  void exportLogs(format);
                }}
              >
                <strong>{format.toUpperCase()}</strong>
                <span className="text-xs text-base-content/50">{t(`logs.exportFormat.${format}` as never)}</span>
              </button>
            ))}
            <button className={buttonBase} type="button" onClick={() => setExportFormatOpen(false)}>{t("common.cancel")}</button>
          </section>
          <button className="modal-backdrop" type="button" aria-label={t("common.cancel")} onClick={() => setExportFormatOpen(false)} />
        </DesktopDialog>
      )}
    </section>
  );
}

function formatRemainingTime(totalSeconds: number, locale: "zh-CN" | "en"): string {
  const seconds = Math.max(0, Math.ceil(totalSeconds));
  if (seconds < 60) return locale === "zh-CN" ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return locale === "zh-CN" ? `${minutes} 分钟` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (remainder === 0) return locale === "zh-CN" ? `${hours} 小时` : `${hours}h`;
  return locale === "zh-CN" ? `${hours} 小时 ${remainder} 分钟` : `${hours}h ${remainder}m`;
}

function isNonResumableHistoryCursorError(error: unknown): boolean {
  return /日志分页位置已被设备保留策略移除|日志日期内容已变化/i.test(rawErrorText(error));
}
