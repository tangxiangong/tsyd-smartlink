import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { formatRuntime } from "$lib/format";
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

function alarmSeverityLabel(level: MachineLog["level"]) {
  return level === "ERROR" ? "错误" : "警告";
}

export default function RealtimePage({ realtime, points, recentLogs }: Props) {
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
              <span className="badge badge-sm border-0 bg-black/10 font-bold">{alarmSeverityLabel(alarm.level)}</span>
              <span className="min-w-0 truncate text-sm font-semibold">{alarm.summary}</span>
            </div>
          ))}
        </div>
      )}

      {alarmHistory.length > 0 && (
        <div className="fixed bottom-24 right-3 z-30 grid justify-items-end gap-2.5 sm:right-5 lg:bottom-5">
          {alarmHistoryOpen && (
            <section
              className={`grid max-h-[min(22rem,52vh)] w-[min(25rem,calc(100vw-1.5rem))] gap-2.5 overflow-hidden p-3 ${surface}`}
              aria-label="历史报警信息"
            >
              <div className="flex min-w-0 items-center justify-between gap-3">
                <strong className="text-sm font-bold">历史报警</strong>
                <button
                  className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error"
                  type="button"
                  onClick={clearAllAlarms}
                >
                  清除全部
                </button>
              </div>
              <div className="grid gap-1.5 overflow-auto">
                {alarmHistory.map((alarm) => (
                  <article
                    key={alarm.id}
                    className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-field border bg-base-200 px-2.5 py-2 ${
                      alarm.level === "ERROR" ? "border-error/35" : "border-warning/30"
                    }`}
                  >
                    <span
                      className={`${plainBadge(alarm.level === "ERROR" ? "danger" : "warn")} badge-sm min-w-[3.6rem] justify-center`}
                    >
                      {alarmSeverityLabel(alarm.level)}
                    </span>
                    <div className="grid min-w-0 gap-px">
                      <strong className="truncate text-sm font-bold">{alarm.event}</strong>
                      <span className="truncate text-xs font-medium text-base-content/60">{alarm.summary}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <time className="truncate text-xs font-medium tabular-nums text-base-content/55">{alarm.time}</time>
                      <button
                        className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error"
                        type="button"
                        aria-label={`清除报警：${alarm.summary}`}
                        onClick={() => clearAlarm(alarm.id)}
                      >
                        清除
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          <button
            className="btn btn-sm gap-1.5 rounded-full border-warning/35 bg-base-100 shadow-md"
            type="button"
            aria-expanded={alarmHistoryOpen}
            aria-label={`显示历史报警信息，警告 ${warningAlarmCount} 条，错误 ${errorAlarmCount} 条`}
            onClick={() => setAlarmHistoryOpen((open) => !open)}
          >
            <span className={`${plainBadge("warn")} badge-sm`}>
              警告 <strong className="ml-0.5 tabular-nums">{warningAlarmCount}</strong>
            </span>
            <span className={`${plainBadge("danger")} badge-sm`}>
              错误 <strong className="ml-0.5 tabular-nums">{errorAlarmCount}</strong>
            </span>
          </button>
        </div>
      )}

      <section
        className={`flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 ${surface}`}
        aria-label="当前运行状态"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={statusBadge(headlineTones[realtime.headlineStatus])}>{realtime.headline}</span>
          <span className="inline-flex min-w-0 items-baseline gap-1.5 rounded-full bg-base-200 px-2.5 py-1 text-xs font-semibold text-base-content/60">
            <span className="truncate">{realtime.running ? "运行时间" : "上次运行"}</span>
            <strong className="truncate text-sm font-bold tabular-nums text-base-content">{runtimeLabel}</strong>
          </span>
        </div>
        <span className={`inline-flex items-center gap-2 ${statusBadge(realtime.running ? "ok" : "muted")}`}>
          {realtime.running ? "CPR 开启" : "CPR 停止"}
        </span>
      </section>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5" aria-label="关键监护指标">
        <article
          className="col-span-2 grid min-h-[5.5rem] grid-rows-[auto_minmax(0,1fr)] gap-1.5 overflow-hidden rounded-box border border-base-300 border-l-[3px] border-l-primary bg-gradient-to-b from-primary/10 to-base-100 p-3 shadow-sm sm:col-span-1"
          aria-label="按压模式"
        >
          <span className="truncate text-xs font-bold text-base-content/60">按压模式</span>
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
