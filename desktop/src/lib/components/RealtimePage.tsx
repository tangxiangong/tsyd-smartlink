import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { formatRuntime } from "$lib/format";
import { useI18n } from "$lib/i18n-react";
import { plainBadge, statusBadge, surface } from "$lib/ui";
import type { MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
import MetricCard from "./MetricCard";
import TrendPanel from "./TrendPanel";

type Props = {
  realtime: RealtimeState;
  points: TrendPoint[];
  recentLogs: MachineLog[];
};

const headlineTones = { ok: "ok", warn: "warn", error: "danger", idle: "muted" } as const;

function alarmSeverityLabel(level: MachineLog["level"], t: ReturnType<typeof useI18n>["t"]) {
  return level === "ERROR" ? t("realtime.error") : t("realtime.warning");
}

export default function RealtimePage({ realtime, points, recentLogs }: Props) {
  const { t } = useI18n();
  const [activeAlarmIds, setActiveAlarmIds] = useState<string[]>([]);
  const [seenAlarmIds, setSeenAlarmIds] = useState<string[]>([]);
  const [clearedAlarmIds, setClearedAlarmIds] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);

  const metricsById = useMemo(
    () =>
      realtime.metrics.reduce(
        (grouped, metric) => {
          grouped[metric.id] = metric;
          return grouped;
        },
        {} as Record<RealtimeMetric["id"], RealtimeMetric>,
      ),
    [realtime.metrics],
  );

  const orderedMetrics = useMemo(
    () =>
      (["depth", "rate", "tidalVolume", "etco2"] as const)
        .map((id) => metricsById[id])
        .filter((metric): metric is RealtimeMetric => Boolean(metric)),
    [metricsById],
  );

  const runtimeLabel = formatRuntime(realtime.running ? realtime.runtimeSeconds : realtime.lastRuntimeSeconds);

  const alarmHistory = useMemo(
    () =>
      recentLogs.filter(
        (log) => (log.level === "ERROR" || log.level === "WARN") && !clearedAlarmIds.includes(log.id),
      ),
    [recentLogs, clearedAlarmIds],
  );
  const warningAlarmCount = alarmHistory.filter((alarm) => alarm.level === "WARN").length;
  const errorAlarmCount = alarmHistory.filter((alarm) => alarm.level === "ERROR").length;
  const activeAlarms = activeAlarmIds
    .map((id) => alarmHistory.find((alarm) => alarm.id === id))
    .filter((alarm): alarm is MachineLog => Boolean(alarm));
  const visibleAlarmHistory = alarmHistoryOpen ? alarmHistory : alarmHistory.slice(0, 3);

  function dismissAlarm(id: string) {
    setActiveAlarmIds((prev) => prev.filter((alarmId) => alarmId !== id));
  }

  function clearAlarm(id: string) {
    setClearedAlarmIds((prev) => Array.from(new Set([...prev, id])));
    dismissAlarm(id);
  }

  function clearAllAlarms() {
    setClearedAlarmIds((prev) => Array.from(new Set([...prev, ...alarmHistory.map((alarm) => alarm.id)])));
    setActiveAlarmIds([]);
    setAlarmHistoryOpen(false);
  }

  useEffect(() => {
    const newAlarmIds = alarmHistory
      .filter((alarm) => !seenAlarmIds.includes(alarm.id))
      .slice(0, 3)
      .map((alarm) => alarm.id);

    if (newAlarmIds.length === 0) return;

    setSeenAlarmIds((prev) => Array.from(new Set([...prev, ...newAlarmIds])));
    setActiveAlarmIds((prev) => Array.from(new Set([...newAlarmIds, ...prev])).slice(0, 3));

    const timers = newAlarmIds.map((id) => window.setTimeout(() => dismissAlarm(id), 3000));
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory]);

  return (
    <section className="relative grid gap-4 sm:gap-5">
      {activeAlarms.length > 0 && (
        <div
          className="pointer-events-none fixed inset-x-3 top-[3.8rem] z-[60] sm:inset-x-auto sm:right-5 sm:w-[min(22rem,36vw)]"
          aria-live="assertive"
        >
          {activeAlarms.map((alarm, index) => (
            <div
              key={alarm.id}
              role="alert"
              className={`alert absolute inset-x-0 top-0 gap-2 py-2.5 shadow-lg backdrop-blur ${
                alarm.level === "ERROR" ? "alert-error [animation:alarm-pulse_1.4s_ease-in-out_infinite]" : "alert-warning"
              }`}
              style={
                {
                  zIndex: activeAlarms.length - index,
                  transform: `translateY(${index * 0.45}rem) scale(${1 - index * 0.035})`,
                  opacity: 1 - index * 0.08,
                } as CSSProperties
              }
              aria-label={alarm.summary}
            >
              <span className="badge badge-sm border-0 bg-black/10 font-bold">{alarmSeverityLabel(alarm.level, t)}</span>
              <span className="min-w-0 truncate text-sm font-semibold">{alarm.summary}</span>
            </div>
          ))}
        </div>
      )}

      <section
        className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 ${surface}`}
        aria-label={t("realtime.currentStatus")}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={statusBadge(headlineTones[realtime.headlineStatus])}>{realtime.headline}</span>
          <span className="inline-flex min-w-0 items-baseline gap-1.5 rounded-full bg-base-200 px-2.5 py-1 text-xs font-semibold text-base-content/60">
            <span className="truncate">{realtime.running ? t("realtime.runtime") : t("realtime.lastRun")}</span>
            <strong className="truncate text-sm font-bold tabular-nums text-base-content">{runtimeLabel}</strong>
          </span>
        </div>
        <span className={`inline-flex items-center gap-2 ${statusBadge(realtime.running ? "ok" : "muted")}`}>
          {realtime.running ? t("realtime.cprOn") : t("realtime.cprOff")}
        </span>
      </section>

      {realtime.fault && (
        <section className="grid gap-2 rounded-box border border-error/35 bg-error/10 px-3.5 py-3" role="alert" aria-label={t("realtime.currentFault")}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge badge-error badge-sm font-bold">{t("realtime.currentFault")}</span>
            <strong className="text-sm font-extrabold text-error">{realtime.fault.title}</strong>
            <code className="rounded bg-base-100/70 px-1.5 py-0.5 text-xs font-bold text-error">{realtime.fault.codeLabel}</code>
          </div>
          <p className="m-0 text-sm font-medium leading-relaxed text-base-content/70">{realtime.fault.detail}</p>
        </section>
      )}

      {alarmHistory.length > 0 && (
        <section className={`grid gap-2.5 p-3 ${surface}`} aria-label={t("realtime.alarmHistoryInfo")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <strong className="text-sm font-bold">{t("realtime.activeIssues")}</strong>
              <span className={`${plainBadge("warn")} badge-sm`}>{t("realtime.warning")} <strong className="ml-0.5 tabular-nums">{warningAlarmCount}</strong></span>
              <span className={`${plainBadge("danger")} badge-sm`}>{t("realtime.error")} <strong className="ml-0.5 tabular-nums">{errorAlarmCount}</strong></span>
            </div>
            <div className="flex items-center gap-1">
              {alarmHistory.length > 3 && (
                <button className="btn btn-ghost btn-xs" type="button" aria-expanded={alarmHistoryOpen} onClick={() => setAlarmHistoryOpen((open) => !open)}>
                  {alarmHistoryOpen ? t("realtime.collapseIssues") : t("realtime.expandIssues", { count: alarmHistory.length })}
                </button>
              )}
              <button className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error" type="button" onClick={clearAllAlarms}>{t("realtime.clearAll")}</button>
            </div>
          </div>
          <div className="grid gap-1.5">
            {visibleAlarmHistory.map((alarm) => (
              <article key={alarm.id} className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-field border bg-base-200 px-2.5 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center ${alarm.level === "ERROR" ? "border-error/35" : "border-warning/30"}`}>
                <span className={`${plainBadge(alarm.level === "ERROR" ? "danger" : "warn")} badge-sm min-w-[3.6rem] justify-center`}>{alarmSeverityLabel(alarm.level, t)}</span>
                <div className="grid min-w-0 gap-px">
                  <strong className="truncate text-sm font-bold">{alarm.event}</strong>
                  <span className="text-xs font-medium leading-relaxed text-base-content/60">{alarm.summary}</span>
                </div>
                <div className="col-start-2 flex items-center justify-between gap-2 sm:col-start-auto">
                  <time className="truncate text-xs font-medium tabular-nums text-base-content/55">{alarm.time}</time>
                  <button className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error" type="button" aria-label={t("realtime.clearAlarm", { summary: alarm.summary })} onClick={() => clearAlarm(alarm.id)}>{t("realtime.clear")}</button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" aria-label={t("realtime.keyMetrics")}>
        <article
          className="col-span-2 grid min-h-[5.5rem] grid-rows-[auto_minmax(0,1fr)] gap-1.5 overflow-hidden rounded-box border border-base-300 border-l-[3px] border-l-primary bg-gradient-to-b from-primary/10 to-base-100 p-3 shadow-sm sm:col-span-1"
          aria-label={t("realtime.mode")}
        >
          <span className="truncate text-xs font-bold text-base-content/60">{t("realtime.mode")}</span>
          <strong className="self-center justify-self-center truncate text-center text-[clamp(1.5rem,2vw,2rem)] font-bold leading-none tabular-nums text-base-content">
            {realtime.mode}
          </strong>
        </article>
        {orderedMetrics.map((metric) => (
          <MetricCard key={metric.id} metric={metric} />
        ))}
      </div>

      <TrendPanel points={points} />
    </section>
  );
}
