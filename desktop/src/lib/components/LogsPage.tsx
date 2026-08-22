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
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { paginateLogs, paginationItems } from "$lib/log-view";
import { exportMachineLogs, type ExportProgress } from "$lib/tauri-commands";
import type { LogLevel, LogStorageInfo, MachineLog } from "$lib/types";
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
};

export default function LogsPage({
  logs,
  storage = null,
  storageStatus = "ready",
  storageError = null,
  onRefreshStorage,
  showHeading = true,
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

  const exportNoticeTimerRef = useRef<number | null>(null);
  const listStartRef = useRef<HTMLDivElement | null>(null);

  const moduleOptions = useMemo(() => Array.from(new Set(logs.map((log) => log.module))), [logs]);
  const eventOptions = useMemo(() => Array.from(new Set(logs.map((log) => log.event))), [logs]);
  const normalizedQuery = query.trim().toLowerCase();

  function matchesKeyword(log: MachineLog) {
    if (!normalizedQuery) return true;
    return [log.date, log.time, log.level, log.module, log.event, log.summary, log.integrity]
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
  }

  function matchesDateRange(log: MachineLog) {
    return (!startDate || log.date >= startDate) && (!endDate || log.date <= endDate);
  }

  function matchesFilters(log: MachineLog) {
    return (
      matchesKeyword(log) &&
      matchesDateRange(log) &&
      (levelFilter === "all" || log.level === levelFilter) &&
      (moduleFilter === "all" || log.module === moduleFilter) &&
      (eventFilter === "all" || log.event === eventFilter)
    );
  }

  const filteredLogs = logs.filter((log) => matchesFilters(log));
  const logPage = paginateLogs(filteredLogs, currentPage);
  const visibleLogs = logPage.items;
  const pageItems = paginationItems(logPage.page, logPage.totalPages);

  function exportProgressText(progress: ExportProgress) {
    if (progress.phase === "finished") return t("logs.exportFinishedCount", { total: progress.total });
    if (progress.phase === "preparing") return t("logs.exportPreparing");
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

  function levelBadge(level: LogLevel) {
    return `badge badge-soft badge-sm min-w-[3.4rem] justify-center font-bold ${logLevelClass(level)}`;
  }

  function levelLabel(level: LogLevel) {
    if (level === "INFO") return t("logs.levelInfo");
    if (level === "WARN") return t("logs.levelWarn");
    if (level === "ERROR") return t("logs.levelError");
    return t("logs.levelDebug");
  }

  function defaultExportName() {
    const start = startDate.replaceAll("-", "");
    const end = endDate.replaceAll("-", "");
    if (!start && !end) return "tsyd-smartlink-logs-latest.csv";
    return start === end
      ? `tsyd-smartlink-logs-${start}.csv`
      : `tsyd-smartlink-logs-${start || "start"}-${end || "end"}.csv`;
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

  async function exportLogs() {
    setExportError(null);

    if (filteredLogs.length === 0) {
      setExportError({ key: "logs.exportNoRecords" });
      setShowExportNotice(true);
      return;
    }

    try {
      const selectedPath = await save({
        defaultPath: defaultExportName(),
        filters: [{ name: "CSV", extensions: ["csv"] }],
      });

      if (!selectedPath) return;

      setExportPath(selectedPath);
      setIsExporting(true);
      setShowExportNotice(true);
      clearExportNoticeTimer();
      setExportProgress({
        phase: "preparing",
        written: 0,
        total: filteredLogs.length,
        percent: 0,
        path: selectedPath,
      });

      await exportMachineLogs(selectedPath, filteredLogs, locale);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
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
        console.warn("Log export progress listener unavailable", error);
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
            onChange={(e) => {
              setModuleFilter(e.target.value);
              setCurrentPage(1);
            }}
            aria-label={t("logs.moduleAria")}
          >
            <option value="all">{t("logs.allModules")}</option>
            {moduleOptions.map((module) => (
              <option key={module} value={module}>
                {module}
              </option>
            ))}
          </select>
        </label>

        <label className={`${fieldLabel} col-span-8 sm:col-span-4 lg:col-span-3`}>
          <span className={fieldLabelText}>{t("logs.event")}</span>
          <select
            className={selectBase}
            value={eventFilter}
            onChange={(e) => {
              setEventFilter(e.target.value);
              setCurrentPage(1);
            }}
            aria-label={t("logs.eventAria")}
          >
            <option value="all">{t("logs.allEvents")}</option>
            {eventOptions.map((event) => (
              <option key={event} value={event}>
                {event}
              </option>
            ))}
          </select>
        </label>

        <button className={`${buttonBase} col-span-4 sm:col-span-2 lg:col-span-2`} type="button" onClick={clearFilters}>
          <IconLabel icon="refresh" label={t("logs.clearFilters")} />
        </button>
      </section>

      <div ref={listStartRef} className="flex flex-wrap items-center justify-between gap-3 rounded-box border border-base-300 bg-base-100 px-3.5 py-2.5">
        <span className="text-xs font-semibold text-base-content/60">
          {filteredLogs.length === 0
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
          onClick={exportLogs}
        >
          {isExporting && <span className="loading loading-spinner loading-sm" />}
          <IconLabel icon="file-down" label={isExporting ? t("logs.exportingAction") : t("logs.exportAction")} />
        </button>
      </div>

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

          {logPage.totalPages > 1 && (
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

      {showExportNotice && (exportProgress || exportError) && (
        <div className="fixed bottom-5 right-5 z-30" aria-label={t("logs.export")}>
          <section className={`grid w-[min(20rem,calc(100vw-1.5rem))] gap-1.5 p-3 shadow-lg ${surface}`} aria-live="polite">
            <div className="flex min-w-0 items-center justify-between gap-3">
              <strong className="truncate text-sm font-bold text-base-content">{exportNoticeTitle}</strong>
              {exportProgress && <span className="shrink-0 text-sm font-bold tabular-nums text-primary">{exportProgress.percent}%</span>}
            </div>
            {exportProgress && <progress className="progress progress-primary w-full" value={exportProgress.percent} max="100" />}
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
    </section>
  );
}
