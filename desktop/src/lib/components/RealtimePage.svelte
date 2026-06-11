<script lang="ts">
  import { untrack } from "svelte";
  import { formatRuntime } from "$lib/format";
  import { plainBadge, statusBadge, surface } from "$lib/ui";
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

<section class="relative grid gap-4 sm:gap-5">
  {#if activeAlarms.length > 0}
    <div class="pointer-events-none fixed inset-x-3 top-[3.8rem] z-[60] sm:inset-x-auto sm:right-5 sm:w-[min(22rem,36vw)]" aria-live="assertive">
      {#each activeAlarms as alarm, index (alarm.id)}
        <div
          role="alert"
          class={`alert absolute inset-x-0 top-0 gap-2 py-2.5 shadow-lg backdrop-blur ${
            alarm.level === "ERROR"
              ? "alert-error [animation:alarm-pulse_1.4s_ease-in-out_infinite]"
              : "alert-warning"
          }`}
          style={`z-index: ${activeAlarms.length - index}; transform: translateY(${index * 0.45}rem) scale(${1 - index * 0.035}); opacity: ${1 - index * 0.08};`}
          aria-label={alarm.summary}
        >
          <span class="badge badge-sm border-0 bg-black/10 font-bold">{alarmSeverityLabel(alarm.level)}</span>
          <span class="min-w-0 truncate text-sm font-semibold">{alarm.summary}</span>
        </div>
      {/each}
    </div>
  {/if}

  {#if alarmHistory.length > 0}
    <div class="fixed bottom-24 right-3 z-30 grid justify-items-end gap-2.5 sm:right-5 lg:bottom-5">
      {#if alarmHistoryOpen}
        <section class={`grid max-h-[min(22rem,52vh)] w-[min(25rem,calc(100vw-1.5rem))] gap-2.5 overflow-hidden p-3 ${surface}`} aria-label="历史报警信息">
          <div class="flex min-w-0 items-center justify-between gap-3">
            <strong class="text-sm font-bold">历史报警</strong>
            <button class="btn btn-ghost btn-xs text-base-content/60 hover:btn-error" type="button" onclick={clearAllAlarms}>清除全部</button>
          </div>
          <div class="grid gap-1.5 overflow-auto">
            {#each alarmHistory as alarm (alarm.id)}
              <article class={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-field border bg-base-200 px-2.5 py-2 ${
                alarm.level === "ERROR" ? "border-error/35" : "border-warning/30"
              }`}>
                <span class={`${plainBadge(alarm.level === "ERROR" ? "danger" : "warn")} badge-sm min-w-[3.6rem] justify-center`}>{alarmSeverityLabel(alarm.level)}</span>
                <div class="grid min-w-0 gap-px">
                  <strong class="truncate text-sm font-bold">{alarm.event}</strong>
                  <span class="truncate text-xs font-medium text-base-content/60">{alarm.summary}</span>
                </div>
                <div class="flex items-center gap-2">
                  <time class="truncate text-xs font-medium tabular-nums text-base-content/55">{alarm.time}</time>
                  <button
                    class="btn btn-ghost btn-xs text-base-content/60 hover:btn-error"
                    type="button"
                    aria-label={`清除报警：${alarm.summary}`}
                    onclick={() => clearAlarm(alarm.id)}
                  >
                    清除
                  </button>
                </div>
              </article>
            {/each}
          </div>
        </section>
      {/if}

      <button
        class="btn btn-sm gap-1.5 rounded-full border-warning/35 bg-base-100 shadow-md"
        type="button"
        aria-expanded={alarmHistoryOpen}
        aria-label={`显示历史报警信息，警告 ${warningAlarmCount} 条，错误 ${errorAlarmCount} 条`}
        onclick={() => {
          alarmHistoryOpen = !alarmHistoryOpen;
        }}
      >
        <span class={`${plainBadge("warn")} badge-sm`}>警告 <strong class="ml-0.5 tabular-nums">{warningAlarmCount}</strong></span>
        <span class={`${plainBadge("danger")} badge-sm`}>错误 <strong class="ml-0.5 tabular-nums">{errorAlarmCount}</strong></span>
      </button>
    </div>
  {/if}

  <section class={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 ${surface}`} aria-label="当前运行状态">
    <div class="flex min-w-0 items-center gap-2.5">
      <span class={statusBadge(headlineTones[realtime.headlineStatus])}>{realtime.headline}</span>
      <span class="inline-flex min-w-0 items-baseline gap-1.5 rounded-full bg-base-200 px-2.5 py-1 text-xs font-semibold text-base-content/60">
        <span class="truncate">{realtime.running ? "运行时间" : "上次运行"}</span>
        <strong class="truncate text-sm font-bold tabular-nums text-base-content">{runtimeLabel}</strong>
      </span>
    </div>
    <span class={`inline-flex items-center gap-2 ${statusBadge(realtime.running ? "ok" : "muted")}`}>
      {realtime.running ? "CPR 开启" : "CPR 停止"}
    </span>
  </section>

  <div class="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" aria-label="关键监护指标">
    <article class="col-span-2 grid min-h-[5.5rem] grid-rows-[auto_minmax(0,1fr)] gap-1.5 overflow-hidden rounded-box border border-base-300 border-l-[3px] border-l-primary bg-gradient-to-b from-primary/10 to-base-100 p-3 shadow-sm sm:col-span-1" aria-label="按压模式">
      <span class="truncate text-xs font-bold text-base-content/60">按压模式</span>
      <strong class="self-center justify-self-center truncate text-center text-[clamp(1.5rem,2vw,2rem)] font-bold leading-none tabular-nums text-base-content">{realtime.mode}</strong>
    </article>
    {#each orderedMetrics as metric (metric.id)}
      <MetricCard {metric} />
    {/each}
  </div>

  <TrendPanel {points} />
</section>
