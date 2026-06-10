<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import "uplot/dist/uPlot.min.css";
  import type uPlot from "uplot";

  type Props = {
    label: string;
    unit: string;
    tone: "accent" | "info" | "ok" | "warn";
    times: string[];
    values: Array<number | null>;
    targetValue: number | null;
  };

  let { label, unit, tone, times, values, targetValue }: Props = $props();

  let host = $state<HTMLDivElement | undefined>();
  let UPlot = $state<typeof uPlot | null>(null);
  let chart: uPlot | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const chartHeight = 96;

  let validValues = $derived(values.filter((value): value is number => Number.isFinite(value)));
  let hasValues = $derived(validValues.length > 0);
  let actualMin = $derived(hasValues ? Math.min(...validValues) : null);
  let actualMax = $derived(hasValues ? Math.max(...validValues) : null);

  function cssVar(name: string, fallback: string) {
    if (!host) return fallback;
    return getComputedStyle(host).getPropertyValue(name).trim() || fallback;
  }

  function toneColor() {
    const tokenMap = {
      accent: "--accent",
      info: "--info",
      ok: "--ok",
      warn: "--warn"
    };

    return cssVar(tokenMap[tone], "#0f8d87");
  }

  function formatValue(value: number) {
    return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
  }

  function uniqueSorted(numbers: number[]) {
    return [...new Set(numbers.map((value) => Number(value.toFixed(3))))].sort((a, b) => a - b);
  }

  function yMarkers() {
    if (actualMin === null || actualMax === null) return [];
    const markers = [actualMin, actualMax];
    if (targetValue !== null) markers.push(targetValue);
    return uniqueSorted(markers);
  }

  function yRange(): [number, number] {
    const markers = yMarkers();
    if (markers.length === 0) return [0, 1];

    const low = Math.min(...markers);
    const high = Math.max(...markers);
    const span = Math.max(high - low, Math.abs(high || low) * 0.04, 1);
    const padding = span * 0.2;
    return [low - padding, high + padding];
  }

  function xRange(): [number, number] {
    if (times.length <= 1) return [-0.5, 0.5];
    return [0, times.length - 1];
  }

  function chartData(): uPlot.AlignedData {
    const x = times.map((_, index) => index);
    const target = targetValue === null ? values.map(() => null) : values.map(() => targetValue);
    return [x, values, target] as uPlot.AlignedData;
  }

  function buildOptions(width: number): uPlot.Options {
    const lineColor = toneColor();
    const borderColor = cssVar("--app-border", "#cbd5d8");
    const mutedColor = cssVar("--app-muted", "#66757b");
    const surfaceColor = cssVar("--surface-2", "#eef5f5");
    const targetColor = cssVar("--app-muted", "#66757b");
    const markers = yMarkers();
    const [rangeMin, rangeMax] = yRange();

    return {
      width,
      height: chartHeight,
      padding: [6, 0, 2, 0],
      legend: { show: false },
      cursor: {
        drag: { x: false, y: false },
        focus: { prox: 16 },
        points: { show: false },
        show: false
      },
      scales: {
        x: {
          time: false,
          range: xRange()
        },
        y: {
          auto: false,
          range: [rangeMin, rangeMax]
        }
      },
      axes: [
        {
          scale: "x",
          side: 2,
          size: 22,
          gap: 6,
          stroke: mutedColor,
          font: "700 11px Inter, system-ui, sans-serif",
          splits: () => times.map((_, index) => index),
          values: (_self, splits) => splits.map((split) => times[split] ?? ""),
          grid: {
            stroke: borderColor,
            width: 1
          },
          ticks: {
            stroke: borderColor,
            width: 1,
            size: 4
          },
          border: {
            stroke: borderColor,
            width: 1
          }
        },
        {
          scale: "y",
          side: 3,
          size: 42,
          gap: 6,
          stroke: mutedColor,
          font: "800 11px Inter, system-ui, sans-serif",
          splits: () => markers,
          values: (_self, splits) => splits.map(formatValue),
          grid: {
            stroke: borderColor,
            width: 1,
            dash: [4, 6]
          },
          ticks: {
            stroke: borderColor,
            width: 1,
            size: 6
          },
          border: {
            stroke: borderColor,
            width: 1
          }
        },
        {
          scale: "y",
          side: 1,
          size: 42,
          gap: 6,
          stroke: mutedColor,
          font: "800 11px Inter, system-ui, sans-serif",
          splits: () => markers,
          values: (_self, splits) => splits.map(formatValue),
          grid: { show: false },
          ticks: {
            stroke: borderColor,
            width: 1,
            size: 6
          },
          border: {
            stroke: borderColor,
            width: 1
          }
        }
      ],
      series: [
        {},
        {
          label,
          stroke: lineColor,
          width: 3,
          spanGaps: false,
          paths: UPlot?.paths.spline?.(),
          points: {
            show: true,
            size: 7,
            width: 2,
            stroke: lineColor,
            fill: surfaceColor
          }
        },
        {
          label: "目标",
          show: targetValue !== null,
          stroke: targetColor,
          width: 1.5,
          dash: [7, 7],
          points: { show: false }
        }
      ]
    };
  }

  function renderChart() {
    if (!UPlot || !host || !hasValues) return;

    chart?.destroy();
    chart = null;

    const width = Math.max(host.clientWidth, 320);
    chart = new UPlot(buildOptions(width), chartData(), host);
  }

  onMount(async () => {
    const module = (await import("uplot")) as unknown as { default?: typeof uPlot };
    UPlot = module.default ?? ((module as unknown) as typeof uPlot);

    resizeObserver = new ResizeObserver(() => {
      if (!chart || !host) return;
      chart.setSize({ width: Math.max(host.clientWidth, 320), height: chartHeight });
    });
    if (host) {
      resizeObserver.observe(host);
    }
  });

  $effect(() => {
    times;
    values;
    targetValue;
    tone;
    UPlot;
    renderChart();
  });

  onDestroy(() => {
    resizeObserver?.disconnect();
    chart?.destroy();
  });
</script>

<div class="grid min-w-0 grid-cols-[4.8rem_minmax(0,1fr)] items-center gap-2" aria-label={`${label}历史曲线`}>
  <div class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.82rem] font-black leading-tight text-[var(--app-ink)]">{label}</div>
  {#if hasValues}
    <div
      class="h-24 min-w-0 overflow-hidden rounded-[0.42rem] border border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] bg-[var(--surface-2)] [&_.u-legend]:hidden [&_.u-title]:hidden [&_.uplot]:w-full [&_canvas]:block"
      bind:this={host}
    ></div>
  {:else}
    <div class="grid h-24 min-w-0 place-items-center overflow-hidden rounded-[0.42rem] border border-[color-mix(in_srgb,var(--app-border)_72%,transparent)] bg-[var(--surface-2)] text-[0.78rem] font-[800] text-[var(--app-muted)]" role="status">暂无有效读数</div>
  {/if}
</div>
