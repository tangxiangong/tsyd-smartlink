<script lang="ts">
  import { plainBadge, surface } from "$lib/ui";
  import type { TrendPoint } from "$lib/types";
  import MetricChart from "./MetricChart.svelte";

  type Props = {
    points: TrendPoint[];
  };

  type TrendSeries = {
    key: "depth" | "rate" | "tidalVolume" | "etco2";
    label: string;
    unit: string;
    tone: "accent" | "info" | "ok" | "warn";
    targetValue: number | null;
    read: (point: TrendPoint) => number | null;
  };

  let { points }: Props = $props();

  const series: TrendSeries[] = [
    {
      key: "depth",
      label: "按压深度",
      unit: "mm",
      tone: "accent",
      targetValue: 40,
      read: (point) => point.depth
    },
    {
      key: "rate",
      label: "按压频率",
      unit: "bpm",
      tone: "info",
      targetValue: 110,
      read: (point) => point.rate
    },
    {
      key: "tidalVolume",
      label: "潮气量",
      unit: "mL",
      tone: "ok",
      targetValue: 500,
      read: (point) => point.tidalVolume
    },
    {
      key: "etco2",
      label: "EtCO₂",
      unit: "mmHg",
      tone: "warn",
      targetValue: null,
      read: (point) => point.etco2
    }
  ];

  let hasPoints = $derived(points.length > 0);
  let times = $derived(points.map((point) => point.minute));
</script>

<section class={`grid gap-4 rounded-lg p-4 ${surface}`} aria-label="监护曲线">
  <div class="flex items-center justify-between gap-4">
    <h2 class="m-0 text-base font-black">监护曲线</h2>
    {#if !hasPoints}
      <span class={plainBadge("muted")}>暂无数据</span>
    {/if}
  </div>

  {#if hasPoints}
    <div class="grid gap-3">
      {#each series as seriesItem (seriesItem.key)}
        <MetricChart
          label={seriesItem.label}
          unit={seriesItem.unit}
          tone={seriesItem.tone}
          {times}
          values={points.map(seriesItem.read)}
          targetValue={seriesItem.targetValue}
        />
      {/each}
    </div>
  {:else}
    <div class="grid min-h-48 place-items-center rounded-[0.45rem] border border-dashed border-[var(--app-border)] bg-[var(--surface-2)] text-[0.86rem] font-[850] text-[var(--app-muted)]" role="status">暂无监护曲线数据</div>
  {/if}
</section>
