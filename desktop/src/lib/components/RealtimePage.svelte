<script lang="ts">
  import { formatRuntime, logLevelClass } from "$lib/format";
  import type { MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
  import IconLabel from "./IconLabel.svelte";
  import MetricCard from "./MetricCard.svelte";
  import TrendPanel from "./TrendPanel.svelte";

  type Props = {
    realtime: RealtimeState;
    points: TrendPoint[];
    recentLogs: MachineLog[];
    onOpenLogs: () => void;
  };

  let { realtime, points, recentLogs, onOpenLogs }: Props = $props();

  const headlineClasses = {
    ok: "status-ok",
    warn: "status-warn",
    error: "status-danger",
    idle: "status-muted"
  };

  let runtimeLabel = $derived(
    formatRuntime(realtime.running ? realtime.runtimeSeconds : realtime.lastRuntimeSeconds)
  );

  let metricsById = $derived(
    realtime.metrics.reduce(
      (grouped, metric) => {
        grouped[metric.id] = metric;
        return grouped;
      },
      {} as Record<RealtimeMetric["id"], RealtimeMetric>
    )
  );

  let orderedMetrics = $derived(
    ["depth", "rate", "tidalVolume", "etco2"]
      .map((id) => metricsById[id as RealtimeMetric["id"]])
      .filter((metric): metric is RealtimeMetric => Boolean(metric))
  );

  let invalidCount = $derived(realtime.metrics.filter((metric) => metric.status === "invalid").length);
  let warnCount = $derived(realtime.metrics.filter((metric) => metric.status === "warn").length);

  let validityClass = $derived(invalidCount > 0 ? "status-danger" : warnCount > 0 ? "status-warn" : "status-ok");
  let validityLabel = $derived(
    invalidCount > 0 ? `${invalidCount} 项数据无效` : warnCount > 0 ? `${warnCount} 项需关注` : "关键数据有效"
  );

  let latestAlarm = $derived(recentLogs.find((log) => log.level === "ERROR" || log.level === "WARN"));
  let alarmClass = $derived(latestAlarm?.level === "ERROR" ? "status-danger" : latestAlarm ? "status-warn" : "status-ok");
  let alarmLabel = $derived(latestAlarm ? `${latestAlarm.module} · ${latestAlarm.summary}` : "无严重报警");
  let recentLogRows = $derived(recentLogs.slice(0, 4));
</script>

<section class="realtime-page">
  <div class="page-heading">
    <div>
      <p class="eyebrow">实时监护</p>
      <h1>TSYD CPR 监护视图</h1>
      <p>只读监护页面，展示设备当前运行状态、关键指标、趋势和最近机器日志。</p>
    </div>
    <span class="read-only-note">只读监护</span>
  </div>

  <section class="headline-band surface" aria-label="当前运行状态">
    <div class="headline-main">
      <span class={`status-pill ${headlineClasses[realtime.headlineStatus]}`}>{realtime.headline}</span>
      <strong>{realtime.summary}</strong>
    </div>
    <dl class="runtime-grid">
      <div>
        <dt>运行模式</dt>
        <dd>{realtime.mode}</dd>
      </div>
      <div>
        <dt>{realtime.running ? "本次运行" : "上次运行"}</dt>
        <dd>{runtimeLabel}</dd>
      </div>
    </dl>
  </section>

  <div class="metric-grid" aria-label="关键监护指标">
    {#each orderedMetrics as metric (metric.id)}
      <MetricCard {metric} />
    {/each}
  </div>

  <section class="validity-panel soft-surface" aria-label="报警和数据有效性">
    <div>
      <span>报警状态</span>
      <strong>{alarmLabel}</strong>
    </div>
    <div class="chip-row">
      <span class={`status-pill ${alarmClass}`}>{latestAlarm ? latestAlarm.event : "状态平稳"}</span>
      <span class={`status-pill ${validityClass}`}>{validityLabel}</span>
      <span class="status-pill status-info">{realtime.running ? "正在运行" : "设备空闲"}</span>
    </div>
  </section>

  <div class="monitor-layout">
    <TrendPanel {points} />

    <section class="log-panel surface" aria-label="最近机器日志">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">机器日志</p>
          <h2>最近记录</h2>
        </div>
        <button class="text-button focus-ring" type="button" onclick={onOpenLogs}>
          <IconLabel icon="file-text" label="打开日志" />
        </button>
      </div>

      <div class="log-list">
        {#each recentLogRows as log (log.id)}
          <button class="log-row focus-ring" type="button" onclick={onOpenLogs}>
            <span class="log-time">{log.time}</span>
            <span class={`log-level ${logLevelClass(log.level)}`}>{log.level}</span>
            <span class="log-summary">{log.summary}</span>
          </button>
        {/each}
      </div>
    </section>
  </div>
</section>

<style>
  .realtime-page {
    display: grid;
    gap: 0.9rem;
  }

  .page-heading,
  .headline-band,
  .validity-panel,
  .panel-heading {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .page-heading h1,
  .page-heading p,
  .panel-heading h2 {
    margin: 0;
  }

  .eyebrow {
    color: var(--accent-strong);
    font-size: 0.78rem;
    font-weight: 900;
  }

  .page-heading h1 {
    margin-top: 0.18rem;
    font-size: 1.45rem;
    font-weight: 950;
  }

  .page-heading p {
    max-width: 50rem;
    margin-top: 0.32rem;
    color: var(--app-muted);
    font-size: 0.92rem;
    line-height: 1.5;
  }

  .read-only-note {
    flex: 0 0 auto;
    border: 1px solid var(--app-border);
    border-radius: 999px;
    padding: 0.35rem 0.62rem;
    background: var(--surface);
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 850;
  }

  .headline-band {
    align-items: center;
    border-radius: 0.55rem;
    padding: 1rem;
  }

  .headline-main {
    display: grid;
    min-width: 0;
    gap: 0.45rem;
  }

  .headline-main strong {
    overflow: hidden;
    font-size: 1.05rem;
    font-weight: 900;
    line-height: 1.35;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .runtime-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(8.5rem, 1fr));
    gap: 0.65rem;
    margin: 0;
  }

  .runtime-grid div {
    min-width: 0;
    border-radius: 0.45rem;
    padding: 0.72rem 0.78rem;
    background: var(--surface-2);
  }

  .runtime-grid dt {
    color: var(--app-muted);
    font-size: 0.72rem;
    font-weight: 850;
  }

  .runtime-grid dd {
    overflow: hidden;
    margin: 0.18rem 0 0;
    font-size: 1.12rem;
    font-variant-numeric: tabular-nums;
    font-weight: 950;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metric-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.8rem;
  }

  .validity-panel {
    align-items: center;
    border-radius: 0.55rem;
    padding: 0.85rem 1rem;
  }

  .validity-panel div:first-child {
    display: grid;
    min-width: 0;
    gap: 0.14rem;
  }

  .validity-panel span:not(.status-pill) {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-weight: 800;
  }

  .validity-panel strong {
    overflow: hidden;
    font-size: 0.92rem;
    font-weight: 900;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chip-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .monitor-layout {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(23rem, 0.85fr);
    gap: 0.9rem;
    align-items: start;
  }

  .log-panel {
    display: grid;
    gap: 0.8rem;
    border-radius: 0.55rem;
    padding: 1rem;
  }

  .panel-heading {
    align-items: center;
  }

  .panel-heading h2 {
    margin-top: 0.12rem;
    font-size: 1rem;
    font-weight: 920;
  }

  .log-list {
    display: grid;
    gap: 0.45rem;
  }

  .log-row {
    display: grid;
    min-height: 3rem;
    grid-template-columns: 5.9rem 4rem minmax(0, 1fr);
    align-items: center;
    gap: 0.55rem;
    border: 1px solid color-mix(in srgb, var(--app-border) 72%, transparent);
    border-radius: 0.42rem;
    padding: 0.55rem 0.62rem;
    background: var(--surface-2);
    color: var(--app-ink);
    text-align: left;
  }

  .log-row:hover {
    border-color: color-mix(in srgb, var(--accent) 34%, var(--app-border));
    background: var(--accent-soft);
  }

  .log-time,
  .log-level,
  .log-summary {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .log-time {
    color: var(--app-muted);
    font-size: 0.74rem;
    font-variant-numeric: tabular-nums;
    font-weight: 820;
  }

  .log-level {
    border-radius: 999px;
    padding: 0.22rem 0.42rem;
    font-size: 0.68rem;
    font-weight: 900;
    text-align: center;
  }

  .log-summary {
    font-size: 0.82rem;
    font-weight: 820;
  }

  .log-level.badge-success {
    background: var(--ok-soft);
    color: var(--ok);
  }

  .log-level.badge-warning {
    background: var(--warn-soft);
    color: var(--warn);
  }

  .log-level.badge-error {
    background: var(--danger-soft);
    color: var(--danger);
  }

  .log-level.badge-info {
    background: var(--info-soft);
    color: var(--info);
  }
</style>
