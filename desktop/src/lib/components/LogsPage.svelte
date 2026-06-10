<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { save } from "@tauri-apps/plugin-dialog";
  import { buttonBase, eyebrow, fieldLabel, fieldLabelText, inputBase, pageHeading, pageShell, pageTitle, primaryButton, selectBase, softSurface, surface } from "$lib/ui";
  import { logLevelClass } from "$lib/format";
  import { exportMachineLogs, type ExportProgress } from "$lib/tauri-commands";
  import type { LogLevel, MachineLog } from "$lib/types";
  import IconLabel from "./IconLabel.svelte";

  type LevelFilter = LogLevel | "all";

  type Props = {
    logs: MachineLog[];
    showHeading?: boolean;
  };

  let { logs, showHeading = true }: Props = $props();

  let query = $state("");
  let startDate = $state("2026-06-09");
  let endDate = $state("2026-06-09");
  let levelFilter = $state<LevelFilter>("all");
  let moduleFilter = $state("all");
  let eventFilter = $state("all");
  let exportPath = $state("");
  let exportProgress = $state<ExportProgress | null>(null);
  let exportError = $state("");
  let isExporting = $state(false);
  let showExportNotice = $state(false);

  let moduleOptions = $derived(Array.from(new Set(logs.map((log) => log.module))));
  let eventOptions = $derived(Array.from(new Set(logs.map((log) => log.event))));
  let normalizedQuery = $derived(query.trim().toLowerCase());
  let filteredLogs = $derived(logs.filter((log) => matchesFilters(log)));
  let exportStatusText = $derived(exportProgress ? exportProgressText(exportProgress) : "等待导出");
  let exportNoticeTitle = $derived(exportError ? "导出失败" : exportProgress?.phase === "finished" ? "导出完成" : "机器日志导出");

  function clearFilters() {
    query = "";
    startDate = "2026-06-09";
    endDate = "2026-06-09";
    levelFilter = "all";
    moduleFilter = "all";
    eventFilter = "all";
    exportError = "";
  }

  async function exportLogs() {
    exportError = "";

    if (filteredLogs.length === 0) {
      exportError = "没有可导出的记录";
      showExportNotice = true;
      return;
    }

    try {
      const selectedPath = await save({
        defaultPath: defaultExportName(),
        filters: [
          {
            name: "CSV",
            extensions: ["csv"]
          }
        ]
      });

      if (!selectedPath) return;

      exportPath = selectedPath;
      isExporting = true;
      showExportNotice = true;
      clearExportNoticeTimer();
      exportProgress = {
        phase: "preparing",
        written: 0,
        total: filteredLogs.length,
        percent: 0,
        path: selectedPath
      };

      await exportMachineLogs(selectedPath, filteredLogs);
    } catch (error) {
      exportError = error instanceof Error ? error.message : String(error);
      isExporting = false;
      showExportNotice = true;
    }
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

  function matchesDateRange(log: MachineLog) {
    return (!startDate || log.date >= startDate) && (!endDate || log.date <= endDate);
  }

  function matchesKeyword(log: MachineLog) {
    if (!normalizedQuery) return true;

    return [log.date, log.time, log.level, log.module, log.event, log.summary, log.rawText, log.integrity]
      .join(" ")
      .toLowerCase()
      .includes(normalizedQuery);
  }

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

  function exportProgressText(progress: ExportProgress) {
    if (progress.phase === "finished") return `导出完成 ${progress.total} 条`;
    if (progress.phase === "preparing") return "准备导出";
    return `正在导出 ${progress.written}/${progress.total} · ${progress.percent}%`;
  }

  let unlistenProgress: (() => void) | null = null;
  let exportNoticeTimer: number | null = null;

  function clearExportNoticeTimer() {
    if (exportNoticeTimer === null) return;
    window.clearTimeout(exportNoticeTimer);
    exportNoticeTimer = null;
  }

  function scheduleExportNoticeHide() {
    clearExportNoticeTimer();
    exportNoticeTimer = window.setTimeout(() => {
      showExportNotice = false;
      exportNoticeTimer = null;
    }, 3200);
  }

  onMount(async () => {
    try {
      unlistenProgress = await listen<ExportProgress>("log-export-progress", (event) => {
        exportProgress = event.payload;
        exportPath = event.payload.path;
        if (event.payload.phase === "finished") {
          isExporting = false;
          showExportNotice = true;
          scheduleExportNoticeHide();
        }
      });
    } catch (error) {
      console.warn("日志导出进度监听不可用", error);
    }
  });

  onDestroy(() => {
    clearExportNoticeTimer();
    unlistenProgress?.();
  });
</script>

<section class={pageShell} aria-labelledby="logs-title">
  {#if showHeading}
    <div class={pageHeading}>
      <div>
        <p class={eyebrow}>机器日志 / 历史记录</p>
        <h1 class={pageTitle} id="logs-title">TSYD CPR 机器存储日志</h1>
      </div>
    </div>
  {/if}

  <section class={`grid grid-cols-2 items-end gap-2.5 p-3 sm:grid-cols-3 xl:grid-cols-6 ${softSurface}`} aria-label="日志筛选">
    <label class={`${fieldLabel} col-span-2 sm:col-span-3 xl:col-span-1`}>
      <span class={fieldLabelText}>关键词</span>
      <input
        class={inputBase}
        type="search"
        bind:value={query}
        placeholder="搜索日志"
        aria-label="按关键词筛选机器日志"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>开始日期</span>
      <input
        class={inputBase}
        type="date"
        bind:value={startDate}
        aria-label="机器日志开始日期"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>结束日期</span>
      <input
        class={inputBase}
        type="date"
        bind:value={endDate}
        aria-label="机器日志结束日期"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>级别</span>
      <select class={selectBase} bind:value={levelFilter} aria-label="按级别筛选机器日志">
        <option value="all">全部级别</option>
        <option value="INFO">INFO</option>
        <option value="WARN">WARN</option>
        <option value="ERROR">ERROR</option>
        <option value="DEBUG">DEBUG</option>
      </select>
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>模块</span>
      <select class={selectBase} bind:value={moduleFilter} aria-label="按模块筛选机器日志">
        <option value="all">全部模块</option>
        {#each moduleOptions as module}
          <option value={module}>{module}</option>
        {/each}
      </select>
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>事件</span>
      <select class={selectBase} bind:value={eventFilter} aria-label="按事件筛选机器日志">
        <option value="all">全部事件</option>
        {#each eventOptions as event}
          <option value={event}>{event}</option>
        {/each}
      </select>
    </label>

    <button class={`${buttonBase} col-span-2 sm:col-span-1`} type="button" onclick={clearFilters}>
      <IconLabel icon="refresh" label="清除筛选" />
    </button>
  </section>

  <div class="flex items-center justify-end gap-4">
    <span class="text-xs font-semibold text-base-content/60">{filteredLogs.length} 条机器记录</span>
  </div>

  {#if filteredLogs.length === 0}
    <section class={`grid min-h-72 place-content-center gap-2.5 p-4 text-center text-base-content/55 ${surface}`} aria-label="机器日志事件列表">
      <IconLabel icon="search" label="没有匹配的机器日志" size={20} />
    </section>
  {:else}
    <!-- Desktop / tablet: dense table -->
    <section class={`hidden min-h-[19rem] overflow-x-auto md:block ${surface}`} aria-label="机器日志事件列表">
      <table class="table table-pin-rows" aria-label="机器日志事件视图">
        <thead>
          <tr class="bg-base-200 text-xs font-bold text-base-content/60">
            <th class="w-[7.4rem] text-left">时间</th>
            <th class="w-16 text-left">级别</th>
            <th class="w-[6rem] text-left">模块</th>
            <th class="w-[6rem] text-left">事件</th>
            <th class="text-left">摘要</th>
          </tr>
        </thead>
        <tbody>
          {#each filteredLogs as log (log.id)}
            <tr class="hover:bg-primary/8">
              <td class="whitespace-nowrap text-sm font-semibold tabular-nums text-base-content/65">{log.time}</td>
              <td>
                <span class={levelBadge(log.level)}>{log.level}</span>
              </td>
              <td class="truncate text-sm font-medium">{log.module}</td>
              <td class="truncate text-sm font-medium">{log.event}</td>
              <td class="text-sm font-normal">
                {log.summary}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>

    <!-- Mobile: stacked cards (no horizontal scroll on small screens) -->
    <ul class="grid gap-2 md:hidden" aria-label="机器日志事件列表">
      {#each filteredLogs as log (log.id)}
        <li class={`grid gap-1.5 p-3 ${surface}`}>
          <div class="flex items-center justify-between gap-2">
            <span class={levelBadge(log.level)}>{log.level}</span>
            <time class="text-xs font-semibold tabular-nums text-base-content/60">{log.time}</time>
          </div>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-semibold">
            <span>{log.module}</span>
            <span class="text-base-content/40" aria-hidden="true">·</span>
            <span class="text-base-content/75">{log.event}</span>
          </div>
          <p class="m-0 text-sm font-normal text-base-content/80">{log.summary}</p>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="fixed bottom-24 right-3 z-30 flex flex-col items-end gap-2 sm:right-5 lg:bottom-5" aria-label="日志导出">
    {#if showExportNotice && (exportProgress || exportError)}
      <section class={`grid w-[min(20rem,calc(100vw-1.5rem))] gap-1.5 p-3 shadow-lg ${surface}`} aria-live="polite">
        <div class="flex min-w-0 items-center justify-between gap-3">
          <strong class="truncate text-sm font-bold text-base-content">{exportNoticeTitle}</strong>
          {#if exportProgress}
            <span class="shrink-0 text-sm font-bold tabular-nums text-primary">{exportProgress.percent}%</span>
          {/if}
        </div>
        {#if exportProgress}
          <progress class="progress progress-primary w-full" value={exportProgress.percent} max="100"></progress>
        {/if}
        {#if exportPath}
          <span class="truncate text-xs font-medium text-base-content/60" title={exportPath}>
            {fileName(exportPath)}
          </span>
        {/if}
        <span class={`truncate text-xs font-medium ${exportError ? "text-error" : "text-base-content/60"}`}>
          {exportError || exportStatusText}
        </span>
      </section>
    {/if}

    <button
      class={`${buttonBase} ${primaryButton} shrink-0 rounded-full shadow-lg`}
      type="button"
      disabled={isExporting}
      onclick={exportLogs}
    >
      {#if isExporting}<span class="loading loading-spinner loading-sm"></span>{/if}
      <IconLabel icon="file-down" label={isExporting ? "导出中" : "导出"} />
    </button>
  </div>
</section>
