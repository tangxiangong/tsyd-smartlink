<script lang="ts">
  import type { TrendPoint } from "$lib/types";

  type Props = {
    points: TrendPoint[];
  };

  type TrendSeries = {
    key: "depth" | "rate" | "tidalVolume" | "etco2";
    label: string;
    unit: string;
    min: number;
    max: number;
    target: string;
    read: (point: TrendPoint) => number | null;
  };

  let { points }: Props = $props();

  const series: TrendSeries[] = [
    {
      key: "depth",
      label: "深度",
      unit: "mm",
      min: 30,
      max: 60,
      target: "30-60",
      read: (point) => point.depth
    },
    {
      key: "rate",
      label: "频率",
      unit: "bpm",
      min: 90,
      max: 130,
      target: "100-120",
      read: (point) => point.rate
    },
    {
      key: "tidalVolume",
      label: "潮气量",
      unit: "mL",
      min: 200,
      max: 800,
      target: "500",
      read: (point) => point.tidalVolume
    },
    {
      key: "etco2",
      label: "EtCO2",
      unit: "mmHg",
      min: 20,
      max: 50,
      target: "有效读数",
      read: (point) => point.etco2
    }
  ];

  let anomalyText = $derived(
    points
      .filter((point) => point.anomaly)
      .map((point) => `${point.minute} ${point.anomaly}`)
      .join("；")
  );
  let hasPoints = $derived(points.length > 0);

  function barHeight(seriesItem: TrendSeries, point: TrendPoint) {
    const value = seriesItem.read(point);
    if (value === null) return 12;
    const bounded = Math.min(seriesItem.max, Math.max(seriesItem.min, value));
    return 18 + ((bounded - seriesItem.min) / (seriesItem.max - seriesItem.min)) * 72;
  }

  function valueLabel(seriesItem: TrendSeries, point: TrendPoint) {
    const value = seriesItem.read(point);
    return value === null ? "无效" : `${value}${seriesItem.unit}`;
  }

  function trendLabel(seriesItem: TrendSeries, point: TrendPoint) {
    const value = seriesItem.read(point);
    const parts = [`${point.minute} ${seriesItem.label}`];
    if (value === null) {
      parts.push("数据无效");
    } else {
      parts.push(`${value}${seriesItem.unit}`);
    }
    if (point.anomaly) {
      parts.push(`异常标记：${point.anomaly}`);
    }
    return parts.join("，");
  }
</script>

<section class="trend-panel surface" aria-label="实时趋势">
  <div class="panel-heading">
    <div>
      <p class="eyebrow">趋势</p>
      <h2>近 5 分钟监护趋势</h2>
    </div>
    {#if !hasPoints}
      <span class="status-pill status-muted">暂无趋势数据</span>
    {:else if anomalyText}
      <span class="anomaly-marker">{anomalyText}</span>
    {:else}
      <span class="status-pill status-ok">数据连续</span>
    {/if}
  </div>

  {#if hasPoints}
    <div class="trend-grid" style={`--point-count: ${points.length};`}>
      {#each series as seriesItem (seriesItem.key)}
        <div class={`trend-row trend-${seriesItem.key}`}>
          <div class="series-label">
            <strong>{seriesItem.label}</strong>
            <span>{seriesItem.target} {seriesItem.unit}</span>
          </div>
          <div class="series-track" aria-label={`${seriesItem.label}趋势`}>
            {#each points as point (point.minute)}
              <div class="bar-cell">
                <span
                  aria-label={trendLabel(seriesItem, point)}
                  class:invalid={seriesItem.read(point) === null}
                  class:anomaly={point.anomaly}
                  class="bar"
                  role="img"
                  style={`--bar-height: ${barHeight(seriesItem, point)}%;`}
                  title={`${point.minute} ${seriesItem.label} ${valueLabel(seriesItem, point)}`}
                ></span>
              </div>
            {/each}
          </div>
        </div>
      {/each}

      <div class="time-axis" aria-label="时间刻度">
        <span></span>
        <div>
          {#each points as point (point.minute)}
            <span class:anomaly={point.anomaly}>{point.minute}</span>
          {/each}
        </div>
      </div>
    </div>
  {:else}
    <div class="empty-trend" role="status">暂无趋势数据</div>
  {/if}
</section>

<style>
  .trend-panel {
    display: grid;
    gap: 0.9rem;
    border-radius: 0.55rem;
    padding: 1rem;
  }

  .panel-heading {
    display: flex;
    align-items: start;
    justify-content: space-between;
    gap: 1rem;
  }

  .eyebrow,
  .panel-heading h2 {
    margin: 0;
  }

  .eyebrow {
    color: var(--accent-strong);
    font-size: 0.76rem;
    font-weight: 900;
  }

  .panel-heading h2 {
    margin-top: 0.12rem;
    font-size: 1rem;
    font-weight: 920;
  }

  .anomaly-marker {
    max-width: 26rem;
    border-radius: 999px;
    padding: 0.28rem 0.58rem;
    background: var(--warn-soft);
    color: var(--warn);
    font-size: 0.74rem;
    font-weight: 850;
    line-height: 1.25;
    text-align: right;
  }

  .trend-grid {
    display: grid;
    gap: 0.56rem;
  }

  .empty-trend {
    display: grid;
    min-height: 8.5rem;
    place-items: center;
    border: 1px dashed var(--app-border);
    border-radius: 0.45rem;
    background: var(--surface-2);
    color: var(--app-muted);
    font-size: 0.86rem;
    font-weight: 850;
  }

  .trend-row,
  .time-axis {
    display: grid;
    grid-template-columns: 5.8rem minmax(0, 1fr);
    gap: 0.75rem;
    align-items: center;
  }

  .series-label {
    display: grid;
    gap: 0.08rem;
    min-width: 0;
  }

  .series-label strong,
  .series-label span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .series-label strong {
    font-size: 0.83rem;
    font-weight: 900;
  }

  .series-label span {
    color: var(--app-muted);
    font-size: 0.68rem;
    font-weight: 760;
  }

  .series-track {
    display: grid;
    height: 3.25rem;
    grid-template-columns: repeat(var(--point-count), minmax(0, 1fr));
    align-items: end;
    gap: 0.35rem;
    border: 1px solid color-mix(in srgb, var(--app-border) 70%, transparent);
    border-radius: 0.42rem;
    padding: 0.4rem 0.45rem;
    background:
      linear-gradient(180deg, transparent 48%, color-mix(in srgb, var(--app-border) 58%, transparent) 49%, transparent 51%),
      var(--surface-2);
  }

  .bar-cell {
    display: grid;
    height: 100%;
    align-items: end;
  }

  .bar {
    display: block;
    min-height: 0.28rem;
    height: var(--bar-height);
    border-radius: 999px 999px 0.16rem 0.16rem;
    background: var(--series-color);
    opacity: 0.88;
  }

  .bar.invalid {
    background: repeating-linear-gradient(
      45deg,
      var(--danger) 0 3px,
      color-mix(in srgb, var(--danger) 36%, transparent) 3px 6px
    );
    opacity: 0.72;
  }

  .bar.anomaly {
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--warn) 40%, transparent);
  }

  .trend-depth {
    --series-color: var(--accent);
  }

  .trend-rate {
    --series-color: var(--info);
  }

  .trend-tidalVolume {
    --series-color: var(--ok);
  }

  .trend-etco2 {
    --series-color: var(--warn);
  }

  .time-axis div {
    display: grid;
    grid-template-columns: repeat(var(--point-count), minmax(0, 1fr));
    gap: 0.35rem;
  }

  .time-axis span {
    overflow: hidden;
    color: var(--app-muted);
    font-size: 0.68rem;
    font-variant-numeric: tabular-nums;
    font-weight: 760;
    text-align: center;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .time-axis span.anomaly {
    color: var(--warn);
    font-weight: 900;
  }
</style>
