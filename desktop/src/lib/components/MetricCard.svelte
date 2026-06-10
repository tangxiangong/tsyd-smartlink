<script lang="ts">
  import type { RealtimeMetric } from "$lib/types";

  type Props = {
    metric: RealtimeMetric;
  };

  let { metric }: Props = $props();

  const toneClasses = {
    ok: "border-l-[var(--ok)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--ok-soft)_58%,transparent),transparent_86%),var(--surface)]",
    warn: "border-l-[var(--warn)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--warn-soft)_58%,transparent),transparent_86%),var(--surface)]",
    invalid: "border-l-[var(--danger)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--danger-soft)_58%,transparent),transparent_86%),var(--surface)]"
  };

  let targetValue = $derived(metric.target?.replace(/^(目标|设定)\s*/, "") ?? "暂无");
</script>

<article
  class={`min-h-[5.25rem] overflow-hidden rounded-[0.48rem] border border-l-[0.24rem] border-[var(--app-border)] p-2.5 shadow-[var(--soft-shadow)] ${toneClasses[metric.status]} ${
    metric.target ? "grid content-between gap-1.5" : "grid grid-rows-[auto_minmax(0,1fr)] gap-1.5"
  }`}
>
  <span class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] font-black text-[var(--app-muted)]">{metric.label}</span>

  {#if metric.target}
    <div class="flex min-w-0 items-center justify-between gap-2">
      <span class="shrink-0 text-[0.68rem] font-[850] text-[var(--app-muted)]">目标</span>
      <strong class="overflow-hidden text-right text-ellipsis whitespace-nowrap text-[clamp(0.82rem,1vw,1rem)] font-[920] tabular-nums text-[var(--app-ink)]">{targetValue}</strong>
    </div>
  {/if}

  <div class={`flex min-w-0 items-center gap-2 ${metric.target ? "justify-between" : "self-center justify-center"}`}>
    {#if metric.target}
      <span class="shrink-0 text-[0.68rem] font-[850] text-[var(--app-muted)]">实际</span>
    {/if}
    <strong class={`whitespace-nowrap tabular-nums text-[var(--app-ink)] ${metric.target ? "text-[clamp(1rem,1.25vw,1.24rem)] font-black" : "text-center text-[clamp(1.9rem,2.4vw,2.35rem)] font-black leading-none"}`}>
      {metric.value}<em class={`ml-0.5 not-italic font-[850] text-[var(--app-muted)] ${metric.target ? "text-[0.72rem]" : "text-[0.66rem]"}`}>{metric.unit}</em>
    </strong>
  </div>
</article>
