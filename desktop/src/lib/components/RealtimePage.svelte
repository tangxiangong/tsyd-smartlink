<script lang="ts">
  import { untrack } from "svelte";
  import { formatRuntime } from "$lib/format";
  import { buttonBase, focusRing, plainBadge, primaryButton, softSurface, statusBadge, surface } from "$lib/ui";
  import type { MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
  import MetricCard from "./MetricCard.svelte";
  import TrendPanel from "./TrendPanel.svelte";

  type Props = {
    realtime: RealtimeState;
    points: TrendPoint[];
    recentLogs: MachineLog[];
  };

  let { realtime, points, recentLogs }: Props = $props();
  let activeAlarmIds = $state<string[]>([]);
  let seenAlarmIds = $state<string[]>([]);
  let clearedAlarmIds = $state<string[]>([]);
  let alarmHistoryOpen = $state(false);

  const headlineTones = {
    ok: "ok",
    warn: "warn",
    error: "danger",
    idle: "muted"
  } as const;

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

  let runtimeLabel = $derived(
    formatRuntime(realtime.running ? realtime.runtimeSeconds : realtime.lastRuntimeSeconds)
  );

  let alarmHistory = $derived(
    recentLogs.filter(
      (log) => (log.level === "ERROR" || log.level === "WARN") && !clearedAlarmIds.includes(log.id)
    )
  );
  let warningAlarmCount = $derived(alarmHistory.filter((alarm) => alarm.level === "WARN").length);
  let errorAlarmCount = $derived(alarmHistory.filter((alarm) => alarm.level === "ERROR").length);
  let activeAlarms = $derived(
    activeAlarmIds
      .map((id) => alarmHistory.find((alarm) => alarm.id === id))
      .filter((alarm): alarm is MachineLog => Boolean(alarm))
  );

  function alarmSeverityLabel(level: MachineLog["level"]) {
    return level === "ERROR" ? "错误" : "警告";
  }

  function dismissAlarm(id: string) {
    activeAlarmIds = activeAlarmIds.filter((alarmId) => alarmId !== id);
  }

  function clearAlarm(id: string) {
    clearedAlarmIds = Array.from(new Set([...clearedAlarmIds, id]));
    dismissAlarm(id);
  }

  function clearAllAlarms() {
    clearedAlarmIds = Array.from(new Set([...clearedAlarmIds, ...alarmHistory.map((alarm) => alarm.id)]));
    activeAlarmIds = [];
    alarmHistoryOpen = false;
  }

  $effect(() => {
    const currentSeenAlarmIds = untrack(() => seenAlarmIds);
    const currentActiveAlarmIds = untrack(() => activeAlarmIds);
    const newAlarmIds = alarmHistory
      .filter((alarm) => !currentSeenAlarmIds.includes(alarm.id))
      .slice(0, 3)
      .map((alarm) => alarm.id);

    if (newAlarmIds.length === 0) return;

    seenAlarmIds = Array.from(new Set([...currentSeenAlarmIds, ...newAlarmIds]));
    activeAlarmIds = Array.from(new Set([...newAlarmIds, ...currentActiveAlarmIds])).slice(0, 3);

    const timers = newAlarmIds.map((id) => window.setTimeout(() => dismissAlarm(id), 3000));

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  });
</script>

<section class="relative grid gap-5">
  {#if activeAlarms.length > 0}
    <div class="pointer-events-none fixed right-5 top-[4.25rem] z-[60] h-20 w-[min(22rem,36vw)]" aria-live="polite">
      {#each activeAlarms as alarm, index (alarm.id)}
        <aside
          class={`absolute inset-x-0 top-0 flex items-center gap-2 rounded-[0.9rem] border bg-[color-mix(in_srgb,var(--surface)_86%,white)] px-3.5 py-2.5 shadow-[0_1.2rem_3rem_rgb(20_31_36_/_0.2),inset_0_1px_0_rgb(255_255_255_/_0.62)] backdrop-blur-xl transition-transform ${
            alarm.level === "ERROR"
              ? "border-[color-mix(in_srgb,var(--danger)_30%,var(--app-border))]"
              : "border-[color-mix(in_srgb,var(--warn)_34%,var(--app-border))]"
          }`}
          style={`z-index: ${activeAlarms.length - index}; transform: translateY(${index * 0.45}rem) scale(${1 - index * 0.035}); opacity: ${1 - index * 0.08};`}
          aria-label={alarm.summary}
        >
          <span class={plainBadge(alarm.level === "ERROR" ? "danger" : "warn")}>{alarmSeverityLabel(alarm.level)}</span>
          <p class="m-0 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[0.86rem] font-[860] leading-snug text-[var(--app-ink)]">{alarm.summary}</p>
        </aside>
      {/each}
    </div>
  {/if}

  {#if alarmHistory.length > 0}
    <div class="fixed bottom-5 right-5 z-30 grid justify-items-end gap-2.5">
      {#if alarmHistoryOpen}
        <section class={`grid max-h-[min(22rem,52vh)] w-[min(25rem,36vw)] gap-2.5 overflow-hidden rounded-xl p-3 shadow-[0_1.4rem_3.2rem_rgb(21_38_44_/_0.22)] max-[1280px]:w-[min(23rem,44vw)] ${surface}`} aria-label="历史报警信息">
          <div class="flex min-w-0 items-center justify-between gap-3">
            <strong class="text-[0.9rem] font-black">历史报警</strong>
            <button class={`${buttonBase} ${focusRing} min-h-7 rounded-[0.42rem] px-2 text-[0.74rem] text-[var(--app-muted)] hover:border-[color-mix(in_srgb,var(--danger)_30%,var(--app-border))] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]`} type="button" onclick={clearAllAlarms}>清除全部</button>
          </div>
          <div class="grid gap-1.5 overflow-auto">
            {#each alarmHistory as alarm (alarm.id)}
              <article class={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-lg border bg-[var(--surface-2)] px-2.5 py-2 ${
                alarm.level === "ERROR"
                  ? "border-[color-mix(in_srgb,var(--danger)_28%,var(--app-border))]"
                  : "border-[color-mix(in_srgb,var(--warn)_22%,var(--app-border))]"
              }`}>
                <span class={`${plainBadge(alarm.level === "ERROR" ? "danger" : "warn")} min-w-[3.8rem] justify-center text-[0.68rem]`}>{alarmSeverityLabel(alarm.level)}</span>
                <div class="grid min-w-0 gap-px">
                  <strong class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.8rem] font-black">{alarm.event}</strong>
                  <span class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] font-[780] text-[var(--app-muted)]">{alarm.summary}</span>
                </div>
                <time class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] font-[780] tabular-nums text-[var(--app-muted)]">{alarm.time}</time>
                <button
                  class={`${buttonBase} ${focusRing} min-h-7 rounded-[0.42rem] px-2 text-[0.72rem] text-[var(--app-muted)] hover:border-[color-mix(in_srgb,var(--danger)_30%,var(--app-border))] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]`}
                  type="button"
                  aria-label={`清除报警：${alarm.summary}`}
                  onclick={() => clearAlarm(alarm.id)}
                >
                  清除
                </button>
              </article>
            {/each}
          </div>
        </section>
      {/if}

      <button
        class={`${focusRing} inline-flex min-h-[2.35rem] items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--warn)_34%,var(--app-border))] bg-[color-mix(in_srgb,var(--surface)_88%,white)] px-2.5 text-[0.82rem] font-black text-[var(--app-ink)] shadow-[0_0.8rem_2rem_rgb(21_38_44_/_0.16)] backdrop-blur`}
        type="button"
        aria-expanded={alarmHistoryOpen}
        aria-label={`显示历史报警信息，警告 ${warningAlarmCount} 条，错误 ${errorAlarmCount} 条`}
        onclick={() => {
          alarmHistoryOpen = !alarmHistoryOpen;
        }}
      >
        <span class={plainBadge("warn")}>
          警告
          <strong class="ml-1 text-[0.72rem] font-black tabular-nums">{warningAlarmCount}</strong>
        </span>
        <span class={plainBadge("danger")}>
          错误
          <strong class="ml-1 text-[0.72rem] font-black tabular-nums">{errorAlarmCount}</strong>
        </span>
      </button>
    </div>
  {/if}

  <section class={`flex items-center justify-between gap-4 rounded-lg px-3 py-2.5 ${surface}`} aria-label="当前运行状态">
    <div class="flex min-w-0 items-center gap-2.5">
      <span class={statusBadge(headlineTones[realtime.headlineStatus])}>{realtime.headline}</span>
      <span class="inline-flex min-w-0 items-baseline gap-1.5 rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-[0.76rem] font-[850] leading-tight text-[var(--app-muted)]">
        <span class="overflow-hidden text-ellipsis whitespace-nowrap">{realtime.running ? "运行时间" : "上次运行"}</span>
        <strong class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.86rem] font-black tabular-nums text-[var(--app-ink)]">{runtimeLabel}</strong>
      </span>
    </div>
    <span class={statusBadge("info")}>{realtime.running ? "CPR 开启" : "CPR 停止"}</span>
  </section>

  <div class="grid grid-cols-[10rem_repeat(3,11rem)_10rem] justify-start gap-2" aria-label="关键监护指标">
    <article class={`grid min-h-[5.25rem] grid-rows-[auto_minmax(0,1fr)] gap-1.5 overflow-hidden rounded-[0.48rem] border border-l-[0.24rem] border-[var(--app-border)] border-l-[var(--accent)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--accent-soft)_62%,transparent),transparent_86%),var(--surface)] p-2.5 shadow-[var(--soft-shadow)]`} aria-label="按压模式">
      <span class="overflow-hidden text-ellipsis whitespace-nowrap text-[0.72rem] font-black text-[var(--app-muted)]">按压模式</span>
      <strong class="self-center justify-self-center overflow-hidden text-ellipsis whitespace-nowrap text-center text-[clamp(1.5rem,2vw,2rem)] font-black leading-none tabular-nums text-[var(--app-ink)]">{realtime.mode}</strong>
    </article>
    {#each orderedMetrics as metric (metric.id)}
      <MetricCard {metric} />
    {/each}
  </div>

  <TrendPanel {points} />
</section>
