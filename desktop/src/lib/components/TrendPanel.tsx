import { useI18n } from "$lib/i18n-react";
import { plainBadge, surface } from "$lib/ui";
import type { I18nKey } from "$lib/i18n";
import type { TrendPoint } from "$lib/types";
import MetricChart from "./MetricChart";

type Props = {
  points: TrendPoint[];
  showEtco2?: boolean;
};

type TrendSeries = {
  key: "depth" | "rate" | "tidalVolume" | "etco2";
  labelKey?: I18nKey;
  label?: string;
  unit: string;
  tone: "accent" | "info" | "ok" | "warn";
  read: (point: TrendPoint) => number | null;
  readTarget: (point: TrendPoint) => number | null;
};

const series: TrendSeries[] = [
  {
    key: "depth",
    labelKey: "realtime.depth",
    unit: "mm",
    tone: "accent",
    read: (point) => point.depth,
    readTarget: (point) => point.targetDepth,
  },
  {
    key: "rate",
    labelKey: "realtime.rate",
    unit: "bpm",
    tone: "info",
    read: (point) => point.rate,
    readTarget: (point) => point.targetRate,
  },
  {
    key: "tidalVolume",
    labelKey: "realtime.tidalVolume",
    unit: "mL",
    tone: "ok",
    read: (point) => point.tidalVolume,
    readTarget: (point) => point.targetTidalVolume,
  },
  {
    key: "etco2",
    label: "EtCO₂",
    unit: "mmHg",
    tone: "warn",
    read: (point) => point.etco2,
    readTarget: () => null,
  },
];

export default function TrendPanel({ points, showEtco2 = true }: Props) {
  const { t } = useI18n();
  const hasPoints = points.length > 0;
  const times = points.map((point) => point.minute);
  const visibleSeries = showEtco2 ? series : series.filter((item) => item.key !== "etco2");

  return (
    <section className={`grid gap-4 p-4 ${surface}`} aria-label={t("trend.title")}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="m-0 text-base font-bold">{t("trend.title")}</h2>
        {!hasPoints && <span className={plainBadge("muted")}>{t("trend.none")}</span>}
      </div>

      {hasPoints ? (
        <div className="grid gap-3 xl:grid-cols-2">
          {visibleSeries.map((seriesItem) => (
            <MetricChart
              key={seriesItem.key}
              label={seriesItem.labelKey ? t(seriesItem.labelKey) : (seriesItem.label ?? "")}
              unit={seriesItem.unit}
              tone={seriesItem.tone}
              times={times}
              values={points.map(seriesItem.read)}
              targetValues={points.map(seriesItem.readTarget)}
            />
          ))}
        </div>
      ) : (
        <div
          className="grid min-h-48 place-items-center rounded-field border border-dashed border-base-300 bg-base-200 text-sm font-semibold text-base-content/55"
          role="status"
        >
          {t("trend.empty")}
        </div>
      )}
    </section>
  );
}
