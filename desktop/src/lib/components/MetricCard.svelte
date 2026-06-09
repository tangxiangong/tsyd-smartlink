<script lang="ts">
  import type { RealtimeMetric } from "$lib/types";

  type Props = {
    metric: RealtimeMetric;
  };

  let { metric }: Props = $props();

  const statusLabels = {
    ok: "正常",
    warn: "关注",
    invalid: "无效"
  };
</script>

<article class={`metric-card surface metric-${metric.status}`}>
  <div class="metric-header">
    <span class="metric-label">{metric.label}</span>
    <span class="metric-status">{statusLabels[metric.status]}</span>
  </div>

  <div class="metric-reading">
    <strong>{metric.value}</strong>
    <span>{metric.unit}</span>
  </div>

  <div class="metric-copy">
    {#if metric.target}
      <span class="metric-target">{metric.target}</span>
    {:else}
      <span class="metric-target muted">暂无目标</span>
    {/if}
    <span class="metric-helper">{metric.helper}</span>
  </div>
</article>

<style>
  .metric-card {
    display: grid;
    min-height: 9.5rem;
    grid-template-rows: auto minmax(3.4rem, 1fr) auto;
    gap: 0.7rem;
    overflow: hidden;
    border-radius: 0.55rem;
    padding: 0.9rem;
    border-left: 0.32rem solid var(--metric-color);
    background:
      linear-gradient(180deg, color-mix(in srgb, var(--metric-soft) 58%, transparent), transparent 86%),
      var(--surface);
  }

  .metric-ok {
    --metric-color: var(--ok);
    --metric-soft: var(--ok-soft);
  }

  .metric-warn {
    --metric-color: var(--warn);
    --metric-soft: var(--warn-soft);
  }

  .metric-invalid {
    --metric-color: var(--danger);
    --metric-soft: var(--danger-soft);
  }

  .metric-header,
  .metric-copy {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.65rem;
    min-width: 0;
  }

  .metric-label {
    overflow: hidden;
    color: var(--app-muted);
    font-size: 0.78rem;
    font-weight: 900;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metric-status {
    flex: 0 0 auto;
    border-radius: 999px;
    padding: 0.22rem 0.48rem;
    background: var(--metric-soft);
    color: var(--metric-color);
    font-size: 0.72rem;
    font-weight: 850;
    line-height: 1;
  }

  .metric-reading {
    display: flex;
    min-width: 0;
    align-items: baseline;
    gap: 0.42rem;
    align-self: center;
  }

  .metric-reading strong {
    overflow: hidden;
    color: var(--app-ink);
    font-size: clamp(2.15rem, 3.1vw, 3.2rem);
    font-variant-numeric: tabular-nums;
    font-weight: 950;
    line-height: 0.95;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metric-reading span {
    color: var(--app-muted);
    font-size: 0.92rem;
    font-weight: 850;
    white-space: nowrap;
  }

  .metric-target,
  .metric-helper {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metric-target {
    color: var(--app-ink);
    font-size: 0.78rem;
    font-weight: 850;
  }

  .metric-target.muted,
  .metric-helper {
    color: var(--app-muted);
  }

  .metric-helper {
    text-align: right;
    font-size: 0.76rem;
    font-weight: 780;
  }
</style>
