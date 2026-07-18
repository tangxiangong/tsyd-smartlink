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
import { exportMachineLogs, type ExportProgress } from "$lib/tauri-commands";
import type { LogLevel, MachineLog } from "$lib/types";
import DateField from "./DateField";
import IconLabel from "./IconLabel";

type LevelFilter = LogLevel | "all";

type Props = {
  logs: MachineLog[];
  showHeading?: boolean;
};

export default function LogsPage({ logs, showHeading = true }: Props) {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("2026-06-09");
  const [endDate, setEndDate] = useState("2026-06-09");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");
  const [exportPath, setExportPath] = useState("");
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<LocalizedText | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [showExportNotice, setShowExportNotice] = useState(false);

  const exportNoticeTimerRef = useRef<number | null>(null);

  const moduleOptions = useMemo(() => Array.from(new Set(logs.map((log) => log.module))), [logs]);
  const eventOptions = useMemo(() => Array.from(new Set(logs.map((log) => log.event))), [logs]);
  const normalizedQuery = query.trim().toLowerCase();

  function matchesKeyword(log: MachineLog) {
    if (!normalizedQuery) return true;
    return [log.date, log.time, log.level, log.module, log.event, log.summary, log.rawText, log.integrity]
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

  function defaultExportName() {
    const start = startDate.replaceAll("-", "");
    const end = endDate.replaceAll("-", "");
    return start === end
      ? `tsyd-smartlink-logs-${start}.csv`
      : `tsyd-smartlink-logs-${start}-${end}.csv`;
  }

  function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path;
  }

  function clearFilters() {
    setQuery("");
    setStartDate("2026-06-09");
    setEndDate("2026-06-09");
    setLevelFilter("all");
    setModuleFilter("all");
    setEventFilter("all");
    setExportError(null);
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

      await exportMachineLogs(selectedPath, filteredLogs);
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

  return (
    <section className={pageShell} aria-labelledby="logs-title">
      {showHeading && (
        <div className={pageHeading}>
          <div>
            <p className={eyebrow}>{t("logs.title")}</p>
          </div>
        </div>
      )}

      <section className={`grid grid-cols-2 items-end gap-2.5 p-3 sm:grid-cols-3 xl:grid-cols-6 ${softSurface}`} aria-label={t("logs.filters")}>
        <label className={`${fieldLabel} col-span-2 sm:col-span-3 xl:col-span-1`}>
          <span className={fieldLabelText}>{t("logs.keyword")}</span>
          <input
            className={inputBase}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("logs.search")}
            aria-label={t("logs.keywordAria")}
          />
        </label>

        <DateField
          label={t("logs.startDate")}
          ariaLabel={t("logs.startDateAria")}
          value={startDate}
          onChange={setStartDate}
        />

        <DateField label={t("logs.endDate")} ariaLabel={t("logs.endDateAria")} value={endDate} onChange={setEndDate} />

        <label className={fieldLabel}>
          <span className={fieldLabelText}>{t("logs.level")}</span>
          <select
            className={selectBase}
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as LevelFilter)}
            aria-label={t("logs.levelAria")}
          >
            <option value="all">{t("logs.allLevels")}</option>
            <option value="INFO">INFO</option>
            <option value="WARN">WARN</option>
            <option value="ERROR">ERROR</option>
            <option value="DEBUG">DEBUG</option>
          </select>
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>{t("logs.module")}</span>
          <select
            className={selectBase}
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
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

        <label className={fieldLabel}>
          <span className={fieldLabelText}>{t("logs.event")}</span>
          <select
            className={selectBase}
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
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

        <button className={`${buttonBase} col-span-2 sm:col-span-1`} type="button" onClick={clearFilters}>
          <IconLabel icon="refresh" label={t("logs.clearFilters")} />
        </button>
      </section>

      <div className="flex items-center justify-end gap-4">
        <span className="text-xs font-semibold text-base-content/60">
          {t("logs.recordCount", { count: filteredLogs.length })}
        </span>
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
                  <th className="w-[6rem] text-left">{t("logs.module")}</th>
                  <th className="w-[6rem] text-left">{t("logs.event")}</th>
                  <th className="text-left">{t("logs.summary")}</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-primary/8">
                    <td className="whitespace-nowrap text-sm font-semibold tabular-nums text-base-content/65">{log.time}</td>
                    <td>
                      <span className={levelBadge(log.level)}>{log.level}</span>
                    </td>
                    <td className="truncate text-sm font-medium">{log.module}</td>
                    <td className="truncate text-sm font-medium">{log.event}</td>
                    <td className="text-sm font-normal">{log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Mobile: stacked cards (no horizontal scroll on small screens) */}
          <ul className="grid gap-2 md:hidden" aria-label={t("logs.eventList")}>
            {filteredLogs.map((log) => (
              <li key={log.id} className={`grid gap-1.5 p-3 ${surface}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className={levelBadge(log.level)}>{log.level}</span>
                  <time className="text-xs font-semibold tabular-nums text-base-content/60">{log.time}</time>
                </div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
                  <span>{log.module}</span>
                  <span className="text-base-content/40" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-base-content/75">{log.event}</span>
                </div>
                <p className="m-0 text-sm font-normal text-base-content/80">{log.summary}</p>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="fixed bottom-24 right-3 z-30 flex flex-col items-end gap-2 sm:right-5 lg:bottom-5" aria-label={t("logs.export")}>
        {showExportNotice && (exportProgress || exportError) && (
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
        )}

        <button
          className={`${buttonBase} ${primaryButton} shrink-0 rounded-full shadow-lg`}
          type="button"
          disabled={isExporting}
          onClick={exportLogs}
        >
          {isExporting && <span className="loading loading-spinner loading-sm" />}
          <IconLabel icon="file-down" label={isExporting ? t("logs.exportingAction") : t("logs.exportAction")} />
        </button>
      </div>
    </section>
  );
}
