<script lang="ts">
  type Props = {
    percent: number;
    compact?: boolean;
  };

  let { percent, compact = false }: Props = $props();
  let clamped = $derived(Math.min(100, Math.max(0, Math.round(percent))));
  let fillClass = $derived(
    clamped <= 20 ? "bg-[var(--danger)]" : clamped <= 40 ? "bg-[var(--warn)]" : "bg-[var(--ok)]"
  );
</script>

<div
  class={`inline-flex items-center text-[var(--app-ink)] ${compact ? "gap-1 text-[0.78rem] font-[800]" : "gap-1.5 text-[0.8rem] font-[800]"}`}
  role="img"
  aria-label={`电池电量 ${clamped}%`}
>
  <div class={`inline-flex items-center ${compact ? "h-[1.125rem] w-[1.65rem]" : "h-5"}`} aria-hidden="true">
    <div
      class={`relative overflow-hidden border-current bg-[var(--surface-3)] ${compact ? "h-[0.76rem] w-[1.38rem] rounded-[0.16rem] border-[1.5px]" : "h-[1.14rem] w-[2.35rem] rounded-[0.2rem] border-2"}`}
    >
      <div class={`h-full ${compact ? "rounded-[0.05rem]" : "rounded-[0.08rem]"} ${fillClass}`} style={`width: ${clamped}%;`}></div>
    </div>
    <div class={`bg-current ${compact ? "h-[0.36rem] w-[0.12rem] rounded-r-[0.12rem]" : "h-[0.52rem] w-[0.18rem] rounded-r-[0.16rem]"}`}></div>
  </div>
  <span class={`text-right text-[var(--app-muted)] ${compact ? "min-w-8" : "min-w-[2.35rem]"}`}>{clamped}%</span>
</div>
