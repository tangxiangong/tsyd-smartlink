import { plainBadge, surface } from "$lib/ui";
import type { TrendPoint } from "$lib/types";
import MetricChart from "./MetricChart";

type Props = {
  points: TrendPoint[];
};

type TrendSeries = {
  key: "depth" | "rate" | "tidalVolume" | "etco2";
  label: string;
  unit: string;
  tone: "accent" | "info" | "ok" | "warn";
  read: (point: TrendPoint) => number | null;
  readTarget: (point: TrendPoint) => number | null;
};

const series: TrendSeries[] = [
  {
    key: "depth",
    label: "按压深度",
    unit: "mm",
    tone: "accent",
    read: (point) => point.depth,
    readTarget: (point) => point.targetDepth,
  },
  {
    key: "rate",
    label: "按压频率",
    unit: "bpm",
    tone: "info",
    read: (point) => point.rate,
    readTarget: (point) => point.targetRate,
  },
  {
    key: "tidalVolume",
    label: "潮气量",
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

export default function TrendPanel({ points }: Props) {
  const hasPoints = points.length > 0;
  const times = points.map((point) => point.minute);

  return (
    <section className={`grid gap-4 p-4 ${surface}`} aria-label="监护曲线">
      <div className="flex items-center justify-between gap-4">
        <h2 className="m-0 text-base font-bold">监护曲线</h2>
        {!hasPoints && <span className={plainBadge("muted")}>暂无数据</span>}
      </div>

      {hasPoints ? (
        <div className="grid gap-3">
          {series.map((seriesItem) => (
            <MetricChart
              key={seriesItem.key}
              label={seriesItem.label}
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
          暂无监护曲线数据
        </div>
      )}
    </section>
  );
}
