<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { save } from "@tauri-apps/plugin-dialog";
  import { buttonBase, eyebrow, fieldLabel, fieldLabelText, focusRing, inputBase, pageHeading, pageShell, pageTitle, primaryButton, selectBase, softSurface, surface } from "$lib/ui";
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
    return `badge min-w-[3.4rem] justify-center rounded-full border-0 px-2 py-1 text-[0.68rem] font-black leading-none ${logLevelClass(level)}`;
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

  <section class={`grid grid-cols-[minmax(11.5rem,1fr)_repeat(2,minmax(7.6rem,0.54fr))_repeat(3,minmax(6.9rem,0.48fr))_auto] items-end gap-1.5 rounded-[0.55rem] p-3 ${softSurface}`} aria-label="日志筛选">
    <label class={fieldLabel}>
      <span class={fieldLabelText}>关键词</span>
      <input
        class={`${inputBase} ${focusRing}`}
        type="search"
        bind:value={query}
        placeholder="搜索日志"
        aria-label="按关键词筛选机器日志"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>开始日期</span>
      <input
        class={`${inputBase} ${focusRing}`}
        type="date"
        bind:value={startDate}
        aria-label="机器日志开始日期"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>结束日期</span>
      <input
        class={`${inputBase} ${focusRing}`}
        type="date"
        bind:value={endDate}
        aria-label="机器日志结束日期"
      />
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>级别</span>
      <select class={`${selectBase} ${focusRing}`} bind:value={levelFilter} aria-label="按级别筛选机器日志">
        <option value="all">全部级别</option>
        <option value="INFO">INFO</option>
        <option value="WARN">WARN</option>
        <option value="ERROR">ERROR</option>
        <option value="DEBUG">DEBUG</option>
      </select>
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>模块</span>
      <select class={`${selectBase} ${focusRing}`} bind:value={moduleFilter} aria-label="按模块筛选机器日志">
        <option value="all">全部模块</option>
        {#each moduleOptions as module}
          <option value={module}>{module}</option>
        {/each}
      </select>
    </label>

    <label class={fieldLabel}>
      <span class={fieldLabelText}>事件</span>
      <select class={`${selectBase} ${focusRing}`} bind:value={eventFilter} aria-label="按事件筛选机器日志">
        <option value="all">全部事件</option>
        {#each eventOptions as event}
          <option value={event}>{event}</option>
        {/each}
      </select>
    </label>

    <button class={`${buttonBase} ${focusRing} h-9 whitespace-nowrap px-2.5 text-[0.82rem]`} type="button" onclick={clearFilters}>
      <IconLabel icon="refresh" label="清除筛选" />
    </button>
  </section>

  <div class="flex items-center justify-end gap-4">
    <span class="text-[0.78rem] font-[820] text-[var(--app-muted)]">{filteredLogs.length} 条机器记录</span>
  </div>

  <section class={`min-h-[19rem] overflow-auto rounded-[0.55rem] ${surface}`} aria-label="机器日志事件列表">
      {#if filteredLogs.length === 0}
        <div class="grid min-h-72 place-content-center gap-2.5 p-4 text-center text-[var(--app-muted)]">
          <IconLabel icon="search" label="没有匹配的机器日志" size={20} />
        </div>
      {:else}
        <table class="table table-fixed w-full border-collapse" aria-label="机器日志事件视图">
          <thead>
            <tr class="bg-[var(--surface-2)] text-[0.72rem] font-black text-[var(--app-muted)]">
              <th class="w-[7.4rem] border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-left">时间</th>
              <th class="w-16 border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-left">级别</th>
              <th class="w-[5.2rem] border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-left">模块</th>
              <th class="w-[5.2rem] border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-left">事件</th>
              <th class="border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-left">摘要</th>
            </tr>
          </thead>
          <tbody>
            {#each filteredLogs as log (log.id)}
              <tr class="bg-[var(--surface)] hover:bg-[var(--accent-soft)]">
                <td class="w-[7.4rem] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-[0.78rem] font-[850] tabular-nums text-[var(--app-muted)]">{log.time}</td>
                <td class="w-16 border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2">
                  <span class={levelBadge(log.level)}>{log.level}</span>
                </td>
                <td class="w-[5.2rem] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-[0.84rem] font-[820]">{log.module}</td>
                <td class="w-[5.2rem] overflow-hidden text-ellipsis whitespace-nowrap border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-[0.84rem] font-[820]">{log.event}</td>
                <td class="overflow-hidden text-ellipsis whitespace-nowrap border-b border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] px-3 py-2 text-[0.84rem] font-[760]">
                  {log.summary}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
  </section>

  <div class="fixed bottom-5 right-5 z-30 flex flex-col items-end gap-2" aria-label="日志导出">
    {#if showExportNotice && (exportProgress || exportError)}
      <section class={`grid w-[min(20rem,34vw)] gap-1.5 rounded-xl p-3 shadow-[0_1rem_2.4rem_rgb(21_38_44_/_0.18)] ${surface}`} aria-live="polite">
        <div class="flex min-w-0 items-center justify-between gap-3">
          <strong class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.84rem] font-black text-[var(--app-ink)]">{exportNoticeTitle}</strong>
          {#if exportProgress}
            <span class="shrink-0 text-[0.76rem] font-black tabular-nums text-[var(--accent-strong)]">{exportProgress.percent}%</span>
          {/if}
        </div>
        {#if exportPath}
          <span class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.7rem] font-[720] text-[var(--app-muted)]" title={exportPath}>
            {fileName(exportPath)}
          </span>
        {/if}
        <span class={`overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] font-[780] ${exportError ? "text-[var(--danger)]" : "text-[var(--app-muted)]"}`}>
          {exportError || exportStatusText}
        </span>
      </section>
    {/if}

    <button
      class={`${buttonBase} ${primaryButton} ${focusRing} h-10 shrink-0 whitespace-nowrap rounded-full px-4 text-[0.84rem] shadow-[0_0.8rem_2rem_rgb(21_38_44_/_0.16)] disabled:cursor-not-allowed disabled:opacity-70`}
      type="button"
      disabled={isExporting}
      onclick={exportLogs}
    >
      <IconLabel icon={exportProgress?.phase === "finished" ? "check-circle" : "download"} label={isExporting ? "导出中" : "导出"} />
    </button>
  </div>
</section>
