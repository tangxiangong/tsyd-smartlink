import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { formatRuntime } from "$lib/format";
import { useI18n } from "$lib/i18n-react";
import { plainBadge, statusBadge, surface } from "$lib/ui";
import type { ConnectionKind, MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
import AuxiliarySensorPanel from "./AuxiliarySensorPanel";
import MetricCard from "./MetricCard";
import TrendPanel from "./TrendPanel";

type Props = {
  realtime: RealtimeState;
  points: TrendPoint[];
  recentLogs: MachineLog[];
  transport: ConnectionKind;
  etco2Mmhg: number | null;
  respirationRateBpm: number | null;
  spo2Percent: number | null;
  pulseRateBpm: number | null;
};

const headlineTones = { ok: "ok", warn: "warn", error: "danger", idle: "muted" } as const;
const headlinePanelTones = {
  ok: "border-l-success",
  warn: "border-l-warning",
  error: "border-l-error",
  idle: "border-l-base-content/25",
} as const;

function alarmSeverityLabel(level: MachineLog["level"], t: ReturnType<typeof useI18n>["t"]) {
  return level === "ERROR" ? t("realtime.faultLabel") : t("realtime.warning");
}

export default function RealtimePage({
  realtime,
  points,
  recentLogs,
  transport,
  etco2Mmhg,
  respirationRateBpm,
  spo2Percent,
  pulseRateBpm,
}: Props) {
  const { t } = useI18n();
  const [activeAlarmIds, setActiveAlarmIds] = useState<string[]>([]);
  const [seenAlarmIds, setSeenAlarmIds] = useState<string[]>(() =>
    recentLogs
      .filter((log) => log.level === "ERROR" || log.level === "WARN")
      .map((log) => log.id),
  );
  const [clearedAlarmIds, setClearedAlarmIds] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);
  const alarmTimersRef = useRef(new Map<string, number>());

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

  const runtimeLabel = formatRuntime(realtime.runtimeSeconds);
  const showRunDetails = realtime.runState !== "idle";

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
    const timer = alarmTimersRef.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    alarmTimersRef.current.delete(id);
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
    const unseenAlarmIds = alarmHistory
      .filter((alarm) => !seenAlarmIds.includes(alarm.id))
      .map((alarm) => alarm.id);

    if (unseenAlarmIds.length === 0) return;

    const newAlarmIds = unseenAlarmIds.slice(0, 3);
    setSeenAlarmIds((prev) => Array.from(new Set([...prev, ...unseenAlarmIds])));
    setActiveAlarmIds((prev) => Array.from(new Set([...newAlarmIds, ...prev])).slice(0, 3));

    newAlarmIds.forEach((id) => {
      if (alarmTimersRef.current.has(id)) return;
      const timer = window.setTimeout(() => dismissAlarm(id), 3000);
      alarmTimersRef.current.set(id, timer);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory]);

  useEffect(() => () => {
    alarmTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    alarmTimersRef.current.clear();
  }, []);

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
              <button
                className="btn btn-ghost btn-xs btn-circle pointer-events-auto ml-auto shrink-0 text-current hover:bg-black/10"
                type="button"
                aria-label={t("realtime.dismissAlert", { summary: alarm.summary })}
                title={t("realtime.dismissAlert", { summary: alarm.summary })}
                onClick={() => dismissAlarm(alarm.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <section
        className={`grid overflow-hidden border-l-4 ${showRunDetails ? "sm:grid-cols-[minmax(0,1fr)_auto]" : ""} ${headlinePanelTones[realtime.headlineStatus]} ${surface}`}
        aria-label={t("realtime.currentStatus")}
      >
        <div className="min-w-0 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className={statusBadge(headlineTones[realtime.headlineStatus])}>{realtime.headline}</span>
            {realtime.running && (
              <span className={`inline-flex items-center gap-2 ${statusBadge("ok")}`}>
                {t("realtime.cprOn")}
              </span>
            )}
          </div>
          <p className="m-0 mt-2 text-sm font-medium leading-relaxed text-base-content/60">{realtime.summary}</p>
        </div>
        {showRunDetails && (
          <div className="flex min-w-[10.5rem] items-center justify-between gap-4 border-t border-base-300 bg-base-200/45 px-4 py-3 sm:block sm:border-l sm:border-t-0 sm:px-5 sm:text-right">
            <span className="text-xs font-bold uppercase tracking-[0.1em] text-base-content/45">
              {t("realtime.runtime")}
            </span>
            <strong className="block text-2xl font-extrabold tracking-[-0.03em] tabular-nums text-base-content sm:mt-1">
              {runtimeLabel}
            </strong>
          </div>
        )}
      </section>

      {realtime.fault && (
        <section className="grid gap-2 rounded-box border border-error/35 bg-error/10 px-3.5 py-3" role="alert" aria-label={t("realtime.currentFault")}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge badge-error badge-sm font-bold">{t("realtime.currentFault")}</span>
            <strong className="text-sm font-extrabold text-error">{realtime.fault.title}</strong>
          </div>
          <p className="m-0 text-sm font-medium leading-relaxed text-base-content/70">{realtime.fault.detail}</p>
        </section>
      )}

      {alarmHistory.length > 0 && (
        <div className="fixed bottom-5 right-5 z-40 grid max-w-[calc(100vw-1.5rem)] justify-items-end gap-2.5">
          {alarmHistoryOpen && (
            <section
              className={`grid max-h-[min(22rem,52vh)] w-[min(25rem,calc(100vw-1.5rem))] gap-2.5 overflow-hidden p-3 shadow-2xl ${surface}`}
              aria-label={t("realtime.connectionAlerts")}
            >
              <div className="flex min-w-0 items-center justify-between gap-3">
                <strong className="text-sm font-extrabold">{t("realtime.connectionAlerts")}</strong>
                <button className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error" type="button" onClick={clearAllAlarms}>
                  {t("realtime.clearAll")}
                </button>
              </div>
              <div className="grid gap-1.5 overflow-auto">
                {alarmHistory.map((alarm) => (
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

          <button
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-warning/35 bg-base-100/95 px-2.5 font-extrabold shadow-xl backdrop-blur transition-transform hover:-translate-y-0.5"
            type="button"
            aria-expanded={alarmHistoryOpen}
            aria-label={t("realtime.showAlarmInfo", { warning: warningAlarmCount, error: errorAlarmCount })}
            onClick={() => setAlarmHistoryOpen((open) => !open)}
          >
            <span className={`${plainBadge("warn")} badge-sm`}>{t("realtime.warning")} <strong className="ml-1 tabular-nums">{warningAlarmCount}</strong></span>
            <span className={`${plainBadge("danger")} badge-sm`}>{t("realtime.faultLabel")} <strong className="ml-1 tabular-nums">{errorAlarmCount}</strong></span>
          </button>
        </div>
      )}

      <section className="grid gap-3" aria-label={t("realtime.keyMetrics")}>
        <div className="flex items-center gap-3">
          <h2 className="m-0 text-sm font-extrabold uppercase tracking-[0.08em] text-base-content/65">{t("realtime.keyMetrics")}</h2>
          <span className="h-px flex-1 bg-base-300" aria-hidden="true" />
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {showRunDetails && (
            <article
              className="col-span-2 grid min-h-[7rem] grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-hidden rounded-box border border-base-300 border-t-[3px] border-t-primary bg-gradient-to-b from-primary/12 to-base-100 p-3.5 shadow-sm sm:col-span-1"
              aria-label={t("realtime.mode")}
            >
              <span className="truncate text-xs font-bold uppercase tracking-[0.08em] text-base-content/50">{t("realtime.mode")}</span>
              <strong className="self-center justify-self-center truncate text-center text-[clamp(1.55rem,2vw,2.1rem)] font-extrabold leading-none tabular-nums text-base-content">
                {realtime.mode}
              </strong>
            </article>
          )}
          {orderedMetrics.map((metric) => (
            <MetricCard key={metric.id} metric={metric} />
          ))}
        </div>
      </section>

      <AuxiliarySensorPanel
        transport={transport}
        etco2Mmhg={etco2Mmhg}
        respirationRateBpm={respirationRateBpm}
        spo2Percent={spo2Percent}
        pulseRateBpm={pulseRateBpm}
      />
      <TrendPanel points={points} />
    </section>
  );
}
