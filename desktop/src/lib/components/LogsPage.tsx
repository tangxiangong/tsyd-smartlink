import { useEffect, useMemo, useRef, useState } from "react";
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
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { paginateLogs, paginationItems } from "$lib/log-view";
import { machineLogMatchesKeyword } from "$lib/historical-logs";
import {
  abortMachineLogExport,
  appendMachineLogExport,
  exportMachineLogs,
  finishMachineLogExport,
  recordUiErrorDiagnosticEvent,
  startMachineLogExport,
  type ExportProgress,
  type LogExportContext,
  type LogExportFormat,
} from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
import type { HistoryFilters, LogLevel, LogStorageInfo, MachineLog } from "$lib/types";
import DateField from "./DateField";
import IconLabel from "./IconLabel";
import LogStorageBar from "./LogStorageBar";

type LevelFilter = LogLevel | "all";

type Props = {
  logs: MachineLog[];
  storage?: LogStorageInfo | null;
  storageStatus?: LogStorageStatus;
  storageError?: string | null;
  onRefreshStorage?: () => void;
  showHeading?: boolean;
  exportContext?: LogExportContext;
  remoteHistory?: {
    page: number; queryingPage: number; hasPrevious: boolean; hasNext: boolean; loading: boolean;
    error: string | null;
    onQuery: (filters: HistoryFilters, action: "reset" | "next" | "previous") => void | Promise<void>;
    streamAll: (
      filters: HistoryFilters,
      onBatch: (logs: MachineLog[], scanned: number, matched: number) => Promise<void>,
      onProgress: (scanned: number, matched: number) => void,
    ) => Promise<{ scanned: number; matched: number }>;
  };
};

export default function LogsPage({
  logs,
  storage = null,
  storageStatus = "ready",
  storageError = null,
  onRefreshStorage,
  showHeading = true,
  exportContext,
  remoteHistory,
}: Props) {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");
  const [currentPage, setCurrentPage] = useState(1);
  const [exportPath, setExportPath] = useState("");
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<LocalizedText | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [showExportNotice, setShowExportNotice] = useState(false);
  const [exportFormatOpen, setExportFormatOpen] = useState(false);

  const exportNoticeTimerRef = useRef<number | null>(null);
  const listStartRef = useRef<HTMLDivElement | null>(null);
  const remoteQueryRef = useRef(remoteHistory?.onQuery);
  remoteQueryRef.current = remoteHistory?.onQuery;

  const moduleOptions = useMemo(
    () => Array.from({ length: 7 }, (_, index) => [String(index + 1), logModuleLabel(index + 1, locale)] as const),
    [locale],
  );
  const eventOptions = useMemo(
    () => SUPPORTED_CPR_LOG_CODES
      .filter((code) => moduleFilter === "all" || (code >> 8) === Number(moduleFilter))
      .map((code) => [String(code), describeCprLog(code, 0, 0, locale).event] as const),
    [locale, moduleFilter],
  );
  const normalizedQuery = query.trim().toLowerCase();
  const historyFilters = useMemo<HistoryFilters>(() => ({
    query: normalizedQuery,
    startDate,
    endDate,
    level: levelFilter,
    moduleId: moduleFilter === "all" ? undefined : Number(moduleFilter),
    eventCode: eventFilter === "all" ? undefined : Number(eventFilter),
  }), [normalizedQuery, startDate, endDate, levelFilter, moduleFilter, eventFilter]);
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

  useEffect(() => {
    if (!remoteHistory) return;
    const timer = window.setTimeout(() => void remoteQueryRef.current?.(historyFilters, "reset"), 250);
    return () => window.clearTimeout(timer);
  }, [historyFilters, locale, Boolean(remoteHistory)]);

  const historyQueryText = remoteHistory
    ? t("logs.historyPageQuerying", {
        page: remoteHistory.queryingPage,
      })
    : "";

  function exportProgressText(progress: ExportProgress) {
    if (progress.phase === "finished") return t("logs.exportFinishedCount", { total: progress.total });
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

  async function exportLogs(format: LogExportFormat) {
    setExportError(null);
    let streamingExportStarted = false;
    let streamingExportPath = "";

    try {
      const selectedPath = await save({
        defaultPath: defaultExportName(format),
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
      });

      if (!selectedPath) return;

      setExportPath(selectedPath);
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
        let exportStarted = false;
        const result = await remoteHistory.streamAll(
          historyFilters,
          async (batch, scanned, matched) => {
            if (!exportStarted) {
              await startMachineLogExport(selectedPath, locale, format);
              exportStarted = true;
              streamingExportStarted = true;
              streamingExportPath = selectedPath;
            }
            await appendMachineLogExport(selectedPath, batch, locale, format, exportContext);
            const total = storage?.totalRecords ?? 0;
            setExportProgress({
              phase: "streaming",
              written: scanned,
              matched,
              total,
              percent: total > 0 ? Math.min(100, Math.round((scanned / total) * 100)) : 0,
              path: selectedPath,
            });
          },
          (scanned, matched) => {
            const total = storage?.totalRecords ?? 0;
            setExportProgress({
              phase: "streaming",
              written: scanned,
              matched,
              total,
              percent: total > 0 ? Math.min(100, Math.round((scanned / total) * 100)) : 0,
              path: selectedPath,
            });
          },
        );
        if (!exportStarted || result.matched === 0) {
          setExportError({ key: "logs.exportNoRecords" });
          setIsExporting(false);
          return;
        }
        await finishMachineLogExport(selectedPath, result.matched, format);
        streamingExportStarted = false;
        setExportProgress({
          phase: "finished",
          written: result.matched,
          total: result.matched,
          percent: 100,
          path: selectedPath,
        });
        setIsExporting(false);
        scheduleExportNoticeHide();
        return;
      }

      if (filteredLogs.length === 0) {
        setExportError({ key: "logs.exportNoRecords" });
        setIsExporting(false);
        return;
      }
      await exportMachineLogs(selectedPath, filteredLogs, locale, format, exportContext);
    } catch (error) {
      if (streamingExportStarted) {
        await abortMachineLogExport(streamingExportPath, format).catch(() => undefined);
      }
      void recordUiErrorDiagnosticEvent("logExport", error);
      setExportError(userFacingErrorText(locale, error, "logExport"));
      setIsExporting(false);
      setShowExportNotice(true);
    }
  }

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
        console.warn("Log export progress listener unavailable");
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
    <section className={pageShell} aria-labelledby="logs-title">
      {showHeading && (
        <div className={pageHeading}>
          <div>
            <p className={eyebrow}>{t("logs.title")}</p>
          </div>
        </div>
      )}

      <LogStorageBar
        storage={storage}
        status={storageStatus}
        error={storageError}
        onRefresh={onRefreshStorage}
      />

      <section className={`grid grid-cols-12 items-end gap-3 p-3.5 sm:p-4 ${softSurface}`} aria-label={t("logs.filters")}>
        <label className={`${fieldLabel} col-span-12 lg:col-span-4`}>
          <span className={fieldLabelText}>{t("logs.keyword")}</span>
          <input
            className={inputBase}
            type="search"
            value={query}
            disabled={isExporting}
            onChange={(e) => {
              setQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder={t("logs.search")}
            aria-label={t("logs.keywordAria")}
          />
        </label>

        <DateField
          className="col-span-6 sm:col-span-3 lg:col-span-2"
          label={t("logs.startDate")}
          ariaLabel={t("logs.startDateAria")}
          value={startDate}
          disabled={isExporting}
          onChange={(value) => {
            setStartDate(value);
            setCurrentPage(1);
          }}
        />

        <DateField
          className="col-span-6 sm:col-span-3 lg:col-span-2"
          label={t("logs.endDate")}
          ariaLabel={t("logs.endDateAria")}
          value={endDate}
          disabled={isExporting}
          onChange={(value) => {
            setEndDate(value);
            setCurrentPage(1);
          }}
        />

        <label className={`${fieldLabel} col-span-6 sm:col-span-3 lg:col-span-2`}>
          <span className={fieldLabelText}>{t("logs.level")}</span>
          <select
            className={selectBase}
            value={levelFilter}
            disabled={isExporting}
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

        <label className={`${fieldLabel} col-span-6 sm:col-span-3 lg:col-span-2`}>
          <span className={fieldLabelText}>{t("logs.module")}</span>
          <select
            className={selectBase}
            value={moduleFilter}
            disabled={isExporting}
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

        <label className={`${fieldLabel} col-span-8 sm:col-span-4 lg:col-span-3`}>
          <span className={fieldLabelText}>{t("logs.event")}</span>
          <select
            className={selectBase}
            value={eventFilter}
            disabled={isExporting}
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

        <button className={`${buttonBase} col-span-4 sm:col-span-2 lg:col-span-2`} type="button" disabled={isExporting} onClick={clearFilters}>
          <IconLabel icon="refresh" label={t("logs.clearFilters")} />
        </button>
      </section>

      <div ref={listStartRef} className="flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 bg-base-100 px-3.5 py-2.5">
        <span className="text-xs font-semibold text-base-content/60">
          {remoteHistory
            ? t("logs.remotePageRecordCount", { page: remoteHistory.page, count: filteredLogs.length })
            : filteredLogs.length === 0
            ? t("logs.recordCount", { count: 0 })
            : t("logs.pageRecordCount", {
                start: logPage.startIndex,
                end: logPage.endIndex,
                total: logPage.totalItems,
              })}
        </span>
        <button
          className={`${buttonBase} ${primaryButton} shrink-0`}
          type="button"
          disabled={isExporting}
          onClick={() => setExportFormatOpen(true)}
        >
          {isExporting && <span className="loading loading-spinner loading-sm" />}
          <IconLabel icon="file-down" label={isExporting ? t("logs.exportingAction") : t("logs.exportAction")} />
        </button>
      </div>

      {remoteHistory?.error && (
        <div className="alert alert-error text-sm">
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

      {filteredLogs.length === 0 ? (
        <section className={`grid min-h-72 place-content-center gap-2.5 p-4 text-center text-base-content/55 ${surface}`} aria-label={t("logs.eventList")}>
          <IconLabel icon="search" label={t("logs.noMatches")} size={20} />
        </section>
      ) : (
        <>
          {/* Desktop / tablet: dense table */}
          <section className={`hidden min-h-[19rem] overflow-x-auto md:block ${surface}`} aria-label={t("logs.eventList")}>
            <table className="table table-pin-rows" aria-label={t("logs.eventView")}>
              <thead>
                <tr className="bg-base-200 text-xs font-bold text-base-content/60">
                  <th className="w-[7.4rem] text-left">{t("logs.time")}</th>
                  <th className="w-16 text-left">{t("logs.level")}</th>
                  <th className="w-[12rem] text-left">{t("logs.record")}</th>
                  <th className="text-left">{t("logs.summary")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-primary/8">
                    <td className="whitespace-nowrap text-sm font-semibold tabular-nums text-base-content/65">{log.time}</td>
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
                  <time className="text-xs font-semibold tabular-nums text-base-content/60">{log.time}</time>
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
              className="flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 bg-base-100 px-3 py-2.5"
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

      {remoteHistory && (remoteHistory.hasPrevious || remoteHistory.hasNext) && (
        <nav className="flex items-center justify-between rounded-box border border-base-300 bg-base-100 px-3 py-2.5" aria-label={t("logs.pagination")}>
          <span className="text-xs font-semibold">{t("logs.pageNumber", { page: remoteHistory.page })}</span>
          <div className="join">
            <button className="btn join-item btn-sm" disabled={!remoteHistory.hasPrevious || remoteHistory.loading || isExporting} onClick={() => void remoteHistory.onQuery(historyFilters, "previous")}>‹</button>
            <button className="btn join-item btn-sm" disabled={!remoteHistory.hasNext || remoteHistory.loading || isExporting} onClick={() => void remoteHistory.onQuery(historyFilters, "next")}>›</button>
          </div>
        </nav>
      )}

      {showExportNotice && (exportProgress || exportError) && (
        <div className="fixed bottom-5 right-5 z-30" aria-label={t("logs.export")}>
          <section className={`grid w-[min(20rem,calc(100vw-1.5rem))] gap-1.5 p-3 shadow-lg ${surface}`} aria-live="polite">
            <div className="flex min-w-0 items-center justify-between gap-3">
              <strong className="truncate text-sm font-bold text-base-content">{exportNoticeTitle}</strong>
              {exportProgressDeterminate && exportProgress && <span className="shrink-0 text-sm font-bold tabular-nums text-primary">{exportProgress.percent}%</span>}
            </div>
            {exportProgress && (
              <progress
                className="progress progress-primary w-full"
                value={exportProgressDeterminate ? exportProgress.percent : undefined}
                max="100"
              />
            )}
            {exportPath && (
              <span className="truncate text-xs font-medium text-base-content/60" title={exportPath}>
                {fileName(exportPath)}
              </span>
            )}
            <span className={`truncate text-xs font-medium ${exportError ? "text-error" : "text-base-content/60"}`}>
              {exportErrorText || exportStatusText}
            </span>
          </section>
        </div>
      )}

      {exportFormatOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/45 p-4" role="presentation" onMouseDown={() => setExportFormatOpen(false)}>
          <section className={`grid w-full max-w-sm gap-3 p-5 shadow-2xl ${surface}`} role="dialog" aria-modal="true" aria-labelledby="log-export-format-title" onMouseDown={(event) => event.stopPropagation()}>
            <div>
              <h2 id="log-export-format-title" className="m-0 text-lg font-extrabold">{t("logs.exportFormatTitle")}</h2>
              <p className="m-0 mt-1 text-sm text-base-content/55">{t("logs.exportFormatHint")}</p>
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
        </div>
      )}
    </section>
  );
}
