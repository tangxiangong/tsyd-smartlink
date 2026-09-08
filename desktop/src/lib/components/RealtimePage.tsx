import { useMemo } from "react";
import { formatRuntime } from "$lib/format";
import { useI18n } from "$lib/i18n-react";
import { statusBadge, surface } from "$lib/ui";
import type { ConnectionKind, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
import AuxiliarySensorPanel from "./AuxiliarySensorPanel";
import MetricCard from "./MetricCard";
import TrendPanel from "./TrendPanel";

type Props = {
  realtime: RealtimeState;
  points: TrendPoint[];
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

export default function RealtimePage({
  realtime,
  points,
  transport,
  etco2Mmhg,
  respirationRateBpm,
  spo2Percent,
  pulseRateBpm,
}: Props) {
  const { t } = useI18n();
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

  return (
    <section className="liquid-monitor-page relative grid gap-4 sm:gap-5">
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
        <section className={`${realtime.headlineStatus === "warn" ? "border border-warning/40 bg-warning/10" : "liquid-error-banner"} grid gap-2 rounded-box px-3.5 py-3`} role="alert" aria-label={t(realtime.headlineStatus === "warn" ? "realtime.warning" : "realtime.currentFault")}>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${realtime.headlineStatus === "warn" ? "badge-warning" : "badge-error"} badge-sm font-bold`}>{t(realtime.headlineStatus === "warn" ? "realtime.warning" : "realtime.currentFault")}</span>
            <strong className={`text-sm font-extrabold ${realtime.headlineStatus === "warn" ? "text-warning" : "text-error"}`}>{realtime.fault.title}</strong>
          </div>
          <p className="m-0 text-sm font-medium leading-relaxed text-base-content/70">{realtime.fault.detail}</p>
        </section>
      )}

      <section className="grid gap-3" aria-label={t("realtime.keyMetrics")}>
        <div className="flex items-center gap-3">
          <h2 className="m-0 text-sm font-extrabold uppercase tracking-[0.08em] text-base-content/65">{t("realtime.keyMetrics")}</h2>
          <span className="h-px flex-1 bg-base-300" aria-hidden="true" />
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
          {showRunDetails && (
            <article
              className="liquid-metric-card col-span-2 grid min-h-[7rem] grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-hidden rounded-box border border-base-300 border-t-[3px] border-t-primary bg-gradient-to-b from-primary/12 to-base-100 p-3.5 shadow-sm sm:col-span-1"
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
