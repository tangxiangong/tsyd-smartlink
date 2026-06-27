import { useI18n } from "$lib/i18n-react";
import type { RealtimeMetric } from "$lib/types";

type Props = {
  metric: RealtimeMetric;
};

const toneClasses = {
  ok: "border-l-success from-success/10",
  warn: "border-l-warning from-warning/12",
  invalid: "border-l-error from-error/12",
};

export default function MetricCard({ metric }: Props) {
  const { t } = useI18n();
  const targetValue = metric.target?.replace(/^(目标|设定|Target)\s*/, "") ?? t("realtime.none");

  return (
    <article
      className={`min-h-[5.5rem] overflow-hidden rounded-box border border-base-300 border-l-[3px] bg-gradient-to-b to-base-100 p-3 shadow-sm transition-colors duration-300 ${toneClasses[metric.status]} ${
        metric.target ? "grid content-between gap-1.5" : "grid grid-rows-[auto_minmax(0,1fr)] gap-1.5"
      }`}
    >
      <span className="truncate text-xs font-bold text-base-content/60">{metric.label}</span>

      {metric.target && (
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="shrink-0 text-xs font-semibold text-base-content/55">{t("realtime.targetLabel")}</span>
          <strong className="truncate text-right text-[clamp(0.82rem,1vw,1rem)] font-bold tabular-nums text-base-content">
            {targetValue}
          </strong>
        </div>
      )}

      <div className={`flex min-w-0 items-center gap-2 ${metric.target ? "justify-between" : "self-center justify-center"}`}>
        {metric.target && <span className="shrink-0 text-xs font-semibold text-base-content/55">{t("realtime.actualLabel")}</span>}
        <strong
          className={`whitespace-nowrap tabular-nums text-base-content ${metric.target ? "text-[clamp(1rem,1.25vw,1.24rem)] font-bold" : "text-center text-[clamp(1.9rem,2.4vw,2.35rem)] font-bold leading-none"}`}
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
