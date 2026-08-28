import { useI18n } from "$lib/i18n-react";
import type { RealtimeMetric } from "$lib/types";

type Props = {
  metric: RealtimeMetric;
};

const toneClasses = {
  ok: "border-t-success from-success/10",
  warn: "border-t-warning from-warning/12",
  invalid: "border-t-error from-error/12",
};

export default function MetricCard({ metric }: Props) {
  const { t } = useI18n();
  const targetValue = metric.target?.replace(/^(目标|设定|Target)\s*/, "") ?? t("realtime.none");

  return (
    <article
      className={`liquid-metric-card min-h-[7rem] overflow-hidden rounded-box border border-base-300 border-t-[3px] bg-gradient-to-b to-base-100 p-3.5 shadow-sm transition-colors duration-300 ${toneClasses[metric.status]} ${
        metric.target ? "grid content-between gap-2" : "grid grid-rows-[auto_minmax(0,1fr)] gap-2"
      }`}
    >
      <span className="truncate text-xs font-bold uppercase tracking-[0.08em] text-base-content/50">{metric.label}</span>

      {metric.target && (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0 text-xs font-semibold text-base-content/55">{t("realtime.targetLabel")}</span>
          <strong className="truncate text-right text-[clamp(0.86rem,1vw,1rem)] font-extrabold tabular-nums text-base-content">
            {targetValue}
          </strong>
        </div>
      )}

      <div className={`flex min-w-0 items-center gap-2 ${metric.target ? "justify-between" : "self-center justify-center"}`}>
        {metric.target && <span className="shrink-0 text-xs font-semibold text-base-content/55">{t("realtime.actualLabel")}</span>}
        <strong
          className={`whitespace-nowrap tabular-nums text-base-content ${metric.target ? "text-[clamp(1.2rem,1.55vw,1.65rem)] font-extrabold" : "text-center text-[clamp(2.1rem,2.7vw,2.65rem)] font-extrabold leading-none"}`}
        >
          {metric.value}
          <em
            className={`ml-0.5 font-semibold not-italic text-base-content/55 ${metric.target ? "text-xs" : "text-[0.66rem]"}`}
          >
            {metric.unit}
          </em>
        </strong>
      </div>
    </article>
  );
}
