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
import { exportMachineLogs, type ExportProgress } from "$lib/tauri-commands";
import type { LogLevel, MachineLog } from "$lib/types";
import IconLabel from "./IconLabel";

type LevelFilter = LogLevel | "all";

type Props = {
  logs: MachineLog[];
  showHeading?: boolean;
};

export default function LogsPage({ logs, showHeading = true }: Props) {
  const [query, setQuery] = useState("");
  const [startDate, setStartDate] = useState("2026-06-09");
  const [endDate, setEndDate] = useState("2026-06-09");
  const [levelFilter, setLevelFilter] = useState<LevelFilter>("all");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [eventFilter, setEventFilter] = useState("all");
  const [exportPath, setExportPath] = useState("");
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState("");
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
    if (progress.phase === "finished") return `导出完成 ${progress.total} 条`;
    if (progress.phase === "preparing") return "准备导出";
    return `正在导出 ${progress.written}/${progress.total} · ${progress.percent}%`;
  }

  const exportStatusText = exportProgress ? exportProgressText(exportProgress) : "等待导出";
  const exportNoticeTitle = exportError
    ? "导出失败"
    : exportProgress?.phase === "finished"
      ? "导出完成"
      : "日志导出";

  function levelBadge(level: LogLevel) {
    return `badge badge-soft badge-sm min-w-[3.4rem] justify-center font-bold ${logLevelClass(level)}`;
  }

  function defaultExportName() {
    const start = startDate.replaceAll("-", "");
    const end = endDate.replaceAll("-", "");
    return start === end ? `tsyd-cpr-logs-${start}.csv` : `tsyd-cpr-logs-${start}-${end}.csv`;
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
    setExportError("");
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
    setExportError("");

    if (filteredLogs.length === 0) {
      setExportError("没有可导出的记录");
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
        console.warn("日志导出进度监听不可用", error);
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
            <p className={eyebrow}>日志</p>
          </div>
        </div>
      )}

      <section className={`grid grid-cols-2 items-end gap-2.5 p-3 sm:grid-cols-3 xl:grid-cols-6 ${softSurface}`} aria-label="日志筛选">
        <label className={`${fieldLabel} col-span-2 sm:col-span-3 xl:col-span-1`}>
          <span className={fieldLabelText}>关键词</span>
          <input
            className={inputBase}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索日志"
            aria-label="按关键词筛选日志"
          />
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>开始日期</span>
          <input
            className={inputBase}
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            aria-label="日志开始日期"
          />
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>结束日期</span>
          <input
            className={inputBase}
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            aria-label="日志结束日期"
          />
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>级别</span>
          <select
            className={selectBase}
            value={levelFilter}
            onChange={(e) => setLevelFilter(e.target.value as LevelFilter)}
            aria-label="按级别筛选日志"
          >
            <option value="all">全部级别</option>
            <option value="INFO">INFO</option>
            <option value="WARN">WARN</option>
            <option value="ERROR">ERROR</option>
            <option value="DEBUG">DEBUG</option>
          </select>
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>模块</span>
          <select
            className={selectBase}
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            aria-label="按模块筛选日志"
          >
            <option value="all">全部模块</option>
            {moduleOptions.map((module) => (
              <option key={module} value={module}>
                {module}
              </option>
            ))}
          </select>
        </label>

        <label className={fieldLabel}>
          <span className={fieldLabelText}>事件</span>
          <select
            className={selectBase}
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
            aria-label="按事件筛选日志"
          >
            <option value="all">全部事件</option>
            {eventOptions.map((event) => (
              <option key={event} value={event}>
                {event}
              </option>
            ))}
          </select>
        </label>

        <button className={`${buttonBase} col-span-2 sm:col-span-1`} type="button" onClick={clearFilters}>
          <IconLabel icon="refresh" label="清除筛选" />
        </button>
      </section>

      <div className="flex items-center justify-end gap-4">
        <span className="text-xs font-semibold text-base-content/60">{filteredLogs.length} 条机器记录</span>
      </div>

      {filteredLogs.length === 0 ? (
        <section className={`grid min-h-72 place-content-center gap-2.5 p-4 text-center text-base-content/55 ${surface}`} aria-label="日志事件列表">
          <IconLabel icon="search" label="没有匹配的日志" size={20} />
        </section>
      ) : (
        <>
          {/* Desktop / tablet: dense table */}
          <section className={`hidden min-h-[19rem] overflow-x-auto md:block ${surface}`} aria-label="日志事件列表">
            <table className="table table-pin-rows" aria-label="日志事件视图">
              <thead>
                <tr className="bg-base-200 text-xs font-bold text-base-content/60">
                  <th className="w-[7.4rem] text-left">时间</th>
                  <th className="w-16 text-left">级别</th>
                  <th className="w-[6rem] text-left">模块</th>
                  <th className="w-[6rem] text-left">事件</th>
                  <th className="text-left">摘要</th>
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
          <ul className="grid gap-2 md:hidden" aria-label="日志事件列表">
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

      <div className="fixed bottom-24 right-3 z-30 flex flex-col items-end gap-2 sm:right-5 lg:bottom-5" aria-label="日志导出">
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
              {exportError || exportStatusText}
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
          <IconLabel icon="file-down" label={isExporting ? "导出中" : "导出"} />
        </button>
      </div>
    </section>
  );
}
