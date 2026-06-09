<script lang="ts">
  import { logLevelClass } from "$lib/format";
  import type { LogView, MachineLog } from "$lib/types";
  import IconLabel from "./IconLabel.svelte";

  type Props = {
    logs: MachineLog[];
  };

  let { logs }: Props = $props();

  let view = $state<LogView>("events");
  let query = $state("");
  let selected = $state<MachineLog | null>(null);

  let normalizedQuery = $derived(query.trim().toLowerCase());
  let filteredLogs = $derived(
    normalizedQuery
      ? logs.filter((log) =>
          [log.time, log.level, log.module, log.event, log.summary, log.rawText, log.integrity]
            .join(" ")
            .toLowerCase()
            .includes(normalizedQuery)
        )
      : logs
  );

  let rawEntries = $derived(
    filteredLogs.map((log) => ({
      log,
      lines: log.rawText.split(/\r?\n/).filter(Boolean)
    }))
  );

  $effect(() => {
    if (!selected || !filteredLogs.some((log) => log.id === selected?.id)) {
      selected = filteredLogs[0] ?? null;
    }
  });

  function selectLog(log: MachineLog) {
    selected = log;
  }

  function clearFilters() {
    query = "";
  }
</script>

<section class="logs-page" aria-labelledby="logs-title">
  <div class="page-heading">
    <div>
      <p class="eyebrow">机器日志 / 历史记录</p>
      <h1 id="logs-title">TSYD CPR 机器存储日志</h1>
      <p>查看设备内部保存的事件和原始文本记录，用于回顾机器运行历史。</p>
    </div>
    <span class="history-note">机器历史</span>
  </div>

  <section class="filter-bar soft-surface" aria-label="日志筛选">
    <label class="keyword-field">
      <span>关键词</span>
      <input
        class="focus-ring"
        type="search"
        bind:value={query}
        placeholder="搜索时间、级别、模块、事件或记录文本"
        aria-label="按关键词筛选机器日志"
      />
    </label>

    <label>
      <span>日期范围</span>
      <select class="focus-ring" aria-label="日期范围筛选示例">
        <option>今天</option>
        <option>最近 7 天</option>
        <option>最近 30 天</option>
      </select>
    </label>

    <label>
      <span>级别</span>
      <select class="focus-ring" aria-label="级别筛选示例">
        <option>全部级别</option>
        <option>INFO</option>
        <option>WARN</option>
        <option>ERROR</option>
        <option>DEBUG</option>
      </select>
    </label>

    <label>
      <span>模块</span>
      <select class="focus-ring" aria-label="模块筛选示例">
        <option>全部模块</option>
        {#each Array.from(new Set(logs.map((log) => log.module))) as module}
          <option>{module}</option>
        {/each}
      </select>
    </label>

    <label>
      <span>事件</span>
      <select class="focus-ring" aria-label="事件筛选示例">
        <option>全部事件</option>
        {#each Array.from(new Set(logs.map((log) => log.event))) as event}
          <option>{event}</option>
        {/each}
      </select>
    </label>

    <button class="text-button focus-ring clear-button" type="button" onclick={clearFilters}>
      <IconLabel icon="refresh" label="清除筛选" />
    </button>
  </section>

  <div class="view-toolbar">
    <div class="segmented soft-surface" role="group" aria-label="日志视图切换">
      <button
        class="focus-ring"
        class:active={view === "events"}
        type="button"
        aria-pressed={view === "events"}
        onclick={() => (view = "events")}
      >
        事件视图
      </button>
      <button
        class="focus-ring"
        class:active={view === "raw"}
        type="button"
        aria-pressed={view === "raw"}
        onclick={() => (view = "raw")}
      >
        原始文本
      </button>
    </div>
    <span class="result-count">{filteredLogs.length} 条机器记录</span>
  </div>

  <div class="logs-layout">
    <section class="log-browser surface" aria-label={view === "events" ? "机器日志事件列表" : "机器日志原始文本"}>
      {#if filteredLogs.length === 0}
        <div class="empty-state">
          <IconLabel icon="search" label="没有匹配的机器日志" size={20} />
          <p>调整关键词或清除筛选后再查看。</p>
        </div>
      {:else if view === "events"}
        <div class="event-table" role="table" aria-label="机器日志事件视图">
          <div class="table-head" role="row">
            <span role="columnheader">时间</span>
            <span role="columnheader">级别</span>
            <span role="columnheader">模块</span>
            <span role="columnheader">事件</span>
            <span role="columnheader">摘要</span>
          </div>
          <div class="table-body">
            {#each filteredLogs as log (log.id)}
              <button
                class="event-row focus-ring"
                class:selected={selected?.id === log.id}
                type="button"
                role="row"
                aria-current={selected?.id === log.id ? "true" : undefined}
                onclick={() => selectLog(log)}
              >
                <span class="time-cell" role="cell">{log.time}</span>
                <span role="cell">
                  <span class={`level-badge ${logLevelClass(log.level)}`}>{log.level}</span>
                </span>
                <span class="truncate-cell" role="cell">{log.module}</span>
                <span class="truncate-cell" role="cell">{log.event}</span>
                <span class="summary-cell" role="cell">{log.summary}</span>
              </button>
            {/each}
          </div>
        </div>
      {:else}
        <div class="raw-list" aria-label="机器日志原始文本预览">
          {#each rawEntries as entry (entry.log.id)}
            <button
              class="raw-entry focus-ring"
              class:selected={selected?.id === entry.log.id}
              type="button"
              aria-current={selected?.id === entry.log.id ? "true" : undefined}
              onclick={() => selectLog(entry.log)}
            >
              <span class="raw-meta">
                <span class="time-cell">{entry.log.time}</span>
                <span class={`level-badge ${logLevelClass(entry.log.level)}`}>{entry.log.level}</span>
                <span>{entry.log.module}</span>
                <span>{entry.log.event}</span>
              </span>
              <span class="raw-text">
                {#each entry.lines as line}
                  <span>{line}</span>
                {/each}
              </span>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <aside class="detail-panel surface" aria-label="选中的机器日志详情">
      {#if selected}
        <div class="detail-heading">
          <div>
            <p class="eyebrow">记录详情</p>
            <h2>{selected.summary}</h2>
          </div>
          <span class={`level-badge ${logLevelClass(selected.level)}`}>{selected.level}</span>
        </div>

        <dl class="detail-grid">
          <div>
            <dt>时间</dt>
            <dd>{selected.time}</dd>
          </div>
          <div>
            <dt>模块</dt>
            <dd>{selected.module}</dd>
          </div>
          <div>
            <dt>事件</dt>
            <dd>{selected.event}</dd>
          </div>
          <div>
            <dt>完整性</dt>
            <dd>{selected.integrity}</dd>
          </div>
        </dl>

        <section class="detail-raw soft-surface" aria-label="选中日志原始文本">
          <h3>原始文本</h3>
          <pre>{selected.rawText}</pre>
        </section>

        <button class="text-button focus-ring export-button" type="button">
          <IconLabel icon="download" label="导出这条记录" />
        </button>
      {:else}
        <div class="empty-state detail-empty">
          <IconLabel icon="file-text" label="未选择机器日志" size={20} />
          <p>选择一条记录后查看摘要、状态和原始文本。</p>
        </div>
      {/if}
    </aside>
  </div>
</section>

<style>
  .logs-page {
    display: grid;
    gap: 0.85rem;
  }

  .page-heading,
  .detail-heading,
  .view-toolbar {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p,
  .detail-heading h2,
  .detail-raw h3,
  .empty-state p {
    margin: 0;
  }

  .eyebrow {
    color: var(--accent-strong);
    font-size: 0.78rem;
    font-weight: 900;
  }

  .page-heading h1 {
    margin-top: 0.18rem;
    font-size: 1.42rem;
    font-weight: 950;
  }

  .page-heading p {
    max-width: 49rem;
    margin-top: 0.3rem;
    color: var(--app-muted);
    font-size: 0.92rem;
    line-height: 1.5;
  }

  .history-note {
    flex: 0 0 auto;
    border: 1px solid var(--app-border);
    border-radius: 999px;
    padding: 0.34rem 0.62rem;
    background: var(--surface);
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 850;
  }

  .filter-bar {
    display: grid;
    grid-template-columns: minmax(16rem, 1.35fr) repeat(4, minmax(8.5rem, 0.7fr)) auto;
    align-items: end;
    gap: 0.65rem;
    border-radius: 0.55rem;
    padding: 0.78rem;
  }

  .filter-bar label {
    display: grid;
    min-width: 0;
    gap: 0.32rem;
  }

  .filter-bar label span {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .filter-bar input,
  .filter-bar select {
    width: 100%;
    min-width: 0;
    height: 2.35rem;
    border: 1px solid var(--app-border);
    border-radius: 0.42rem;
    padding: 0 0.62rem;
    background: var(--surface);
    color: var(--app-ink);
  }

  .clear-button {
    height: 2.35rem;
    white-space: nowrap;
  }

  .view-toolbar {
    align-items: center;
  }

  .segmented {
    display: inline-grid;
    grid-template-columns: repeat(2, minmax(6rem, 1fr));
    gap: 0.18rem;
    border-radius: 0.5rem;
    padding: 0.18rem;
  }

  .segmented button {
    min-height: 2.12rem;
    border: 0;
    border-radius: 0.35rem;
    padding: 0.35rem 0.75rem;
    background: transparent;
    color: var(--app-muted);
    font-size: 0.84rem;
    font-weight: 850;
  }

  .segmented button.active {
    background: var(--surface);
    color: var(--accent-strong);
    box-shadow: inset 0 0 0 1px var(--app-border);
  }

  .result-count {
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 820;
  }

  .logs-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(20rem, 0.42fr);
    gap: 0.9rem;
    align-items: start;
  }

  .log-browser,
  .detail-panel {
    border-radius: 0.55rem;
  }

  .log-browser {
    min-height: 28rem;
    overflow: hidden;
  }

  .event-table {
    display: grid;
    min-width: 0;
  }

  .table-head,
  .event-row {
    display: grid;
    grid-template-columns: 7.25rem 4.7rem minmax(6rem, 0.78fr) minmax(6rem, 0.72fr) minmax(12rem, 1.65fr);
    align-items: center;
    gap: 0.65rem;
  }

  .table-head {
    min-height: 2.65rem;
    border-bottom: 1px solid var(--app-border);
    padding: 0 0.85rem;
    background: var(--surface-2);
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 900;
  }

  .table-body {
    display: grid;
  }

  .event-row {
    width: 100%;
    min-height: 3.3rem;
    border: 0;
    border-bottom: 1px solid color-mix(in srgb, var(--app-border) 72%, transparent);
    padding: 0 0.85rem;
    background: var(--surface);
    color: var(--app-ink);
    text-align: left;
  }

  .event-row:hover,
  .event-row.selected,
  .raw-entry:hover,
  .raw-entry.selected {
    background: var(--accent-soft);
  }

  .event-row.selected,
  .raw-entry.selected {
    box-shadow: inset 3px 0 0 var(--accent);
  }

  .time-cell,
  .truncate-cell,
  .summary-cell,
  .raw-meta span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .time-cell {
    color: var(--app-muted);
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    font-weight: 850;
  }

  .truncate-cell {
    font-size: 0.84rem;
    font-weight: 820;
  }

  .summary-cell {
    font-size: 0.84rem;
    font-weight: 760;
  }

  .level-badge {
    display: inline-flex;
    justify-content: center;
    min-width: 3.4rem;
    border-radius: 999px;
    padding: 0.23rem 0.45rem;
    font-size: 0.68rem;
    font-weight: 950;
    line-height: 1;
  }

  .level-badge.badge-success {
    background: var(--ok-soft);
    color: var(--ok);
  }

  .level-badge.badge-warning {
    background: var(--warn-soft);
    color: var(--warn);
  }

  .level-badge.badge-error {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .level-badge.badge-info {
    background: var(--info-soft);
    color: var(--info);
  }

  .raw-list {
    display: grid;
  }

  .raw-entry {
    display: grid;
    width: 100%;
    min-height: 5.4rem;
    gap: 0.45rem;
    border: 0;
    border-bottom: 1px solid color-mix(in srgb, var(--app-border) 72%, transparent);
    padding: 0.8rem 0.9rem;
    background: var(--surface);
    color: var(--app-ink);
    text-align: left;
  }

  .raw-meta {
    display: grid;
    grid-template-columns: 7rem 4.4rem minmax(5.5rem, 0.7fr) minmax(5.5rem, 0.7fr);
    align-items: center;
    gap: 0.55rem;
    font-size: 0.82rem;
    font-weight: 850;
  }

  .raw-text {
    display: grid;
    gap: 0.2rem;
    color: var(--app-muted);
    font-family: "SFMono-Regular", "Consolas", "Liberation Mono", monospace;
    font-size: 0.78rem;
    line-height: 1.45;
  }

  .raw-text span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .detail-panel {
    display: grid;
    gap: 0.85rem;
    padding: 1rem;
  }

  .detail-heading {
    align-items: start;
  }

  .detail-heading h2 {
    display: -webkit-box;
    margin-top: 0.18rem;
    overflow: hidden;
    font-size: 1rem;
    font-weight: 920;
    line-height: 1.35;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
  }

  .detail-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.55rem;
    margin: 0;
  }

  .detail-grid div {
    min-width: 0;
    border-radius: 0.42rem;
    padding: 0.65rem;
    background: var(--surface-2);
  }

  .detail-grid dt {
    color: var(--app-muted);
    font-size: 0.7rem;
    font-weight: 850;
  }

  .detail-grid dd {
    overflow: hidden;
    margin: 0.16rem 0 0;
    font-size: 0.85rem;
    font-weight: 880;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .detail-raw {
    display: grid;
    gap: 0.45rem;
    border-radius: 0.5rem;
    padding: 0.75rem;
  }

  .detail-raw h3 {
    font-size: 0.82rem;
    font-weight: 900;
  }

  .detail-raw pre {
    min-height: 9rem;
    max-height: 16rem;
    margin: 0;
    overflow: auto;
    white-space: pre-wrap;
    color: var(--app-ink);
    font-family: "SFMono-Regular", "Consolas", "Liberation Mono", monospace;
    font-size: 0.8rem;
    line-height: 1.55;
  }

  .export-button {
    justify-self: start;
  }

  .empty-state {
    display: grid;
    min-height: 18rem;
    place-content: center;
    gap: 0.55rem;
    padding: 1rem;
    color: var(--app-muted);
    text-align: center;
  }

  .empty-state :global(.icon-mask) {
    color: var(--accent-strong);
  }

  .empty-state p {
    font-size: 0.86rem;
  }

  .detail-empty {
    min-height: 18rem;
  }
</style>
