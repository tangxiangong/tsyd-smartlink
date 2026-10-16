import { useEffect, useMemo, useRef, useState } from "react";
import "uplot/dist/uPlot.min.css";
import type uPlot from "uplot";
import { destroyChartRef } from "$lib/chart-lifecycle";
import { selectChartTickIndexes } from "$lib/chart-scale";
import { useI18n } from "$lib/i18n-react";

type Props = {
  label: string;
  unit: string;
  tone: "accent" | "info" | "ok" | "warn";
  times: string[];
  values: Array<number | null>;
  targetValues: Array<number | null>;
};

const chartHeight = 96;

export default function MetricChart({ label, unit, tone, times, values, targetValues }: Props) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<uPlot | null>(null);
  const uplotRef = useRef<typeof uPlot | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const [uplotReady, setUplotReady] = useState(false);

  const validValues = useMemo(
    () => values.filter((value): value is number => Number.isFinite(value)),
    [values],
  );
  const validTargetValues = useMemo(
    () => targetValues.filter((value): value is number => Number.isFinite(value)),
    [targetValues],
  );
  const hasValues = validValues.length > 0;
  const hasTargets = validTargetValues.length > 0;
  const actualMin = hasValues ? Math.min(...validValues) : null;
  const actualMax = hasValues ? Math.max(...validValues) : null;

  function cssVar(name: string, fallback: string) {
    const host = hostRef.current;
    if (!host) return fallback;
    return getComputedStyle(host).getPropertyValue(name).trim() || fallback;
  }

  function toneColor() {
    const tokenMap = { accent: "--accent", info: "--info", ok: "--ok", warn: "--warn" };
    return cssVar(tokenMap[tone], "#0f8d87");
  }

  function formatValue(value: number) {
    return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
  }

  function uniqueSorted(numbers: number[]) {
    return [...new Set(numbers.map((value) => Number(value.toFixed(3))))].sort((a, b) => a - b);
  }

  function yMarkers() {
    const markers = [...validValues, ...validTargetValues];
    if (markers.length === 0) return [];
    return uniqueSorted([Math.min(...markers), Math.max(...markers)]);
  }

  function yRange(): [number, number] {
    const markers = yMarkers();
    if (markers.length === 0) return [0, 1];
    const low = Math.min(...markers);
    const high = Math.max(...markers);
    const span = Math.max(high - low, Math.abs(high || low) * 0.04, 1);
    const padding = span * 0.2;
    return [low - padding, high + padding];
  }

  function xRange(): [number, number] {
    if (times.length <= 1) return [-0.5, 0.5];
    return [0, times.length - 1];
  }

  function chartData(): uPlot.AlignedData {
    const x = times.map((_, index) => index);
    return [x, values, targetValues] as uPlot.AlignedData;
  }

  function buildOptions(width: number): uPlot.Options {
    const UPlot = uplotRef.current;
    const lineColor = toneColor();
    const borderColor = cssVar("--app-border", "#cbd5d8");
    const mutedColor = cssVar("--app-muted", "#66757b");
    const surfaceColor = cssVar("--surface-2", "#eef5f5");
    const targetColor = cssVar("--app-muted", "#66757b");
    const markers = yMarkers();
    const [rangeMin, rangeMax] = yRange();

    return {
      width,
      height: chartHeight,
      padding: [6, 0, 2, 0],
      legend: { show: false },
      cursor: {
        drag: { x: false, y: false },
        focus: { prox: 16 },
        points: { show: false },
        show: false,
      },
      scales: {
        x: { time: false, range: xRange() },
        y: { auto: false, range: [rangeMin, rangeMax] },
      },
      axes: [
        {
          scale: "x",
          side: 2,
          size: 22,
          gap: 6,
          stroke: mutedColor,
          font: "700 11px Inter, system-ui, sans-serif",
          splits: () => selectChartTickIndexes(times.length, width),
          values: (_self, splits) => splits.map((split) => times[split] ?? ""),
          grid: { stroke: borderColor, width: 1 },
          ticks: { stroke: borderColor, width: 1, size: 4 },
          border: { stroke: borderColor, width: 1 },
        },
        {
          scale: "y",
          side: 3,
          size: 42,
          gap: 6,
          stroke: mutedColor,
          font: "800 11px Inter, system-ui, sans-serif",
          splits: () => markers,
          values: (_self, splits) => splits.map(formatValue),
          grid: { stroke: borderColor, width: 1, dash: [4, 6] },
          ticks: { stroke: borderColor, width: 1, size: 6 },
          border: { stroke: borderColor, width: 1 },
        },
        {
          scale: "y",
          side: 1,
          size: 42,
          gap: 6,
          stroke: mutedColor,
          font: "800 11px Inter, system-ui, sans-serif",
          splits: () => markers,
          values: (_self, splits) => splits.map(formatValue),
          grid: { show: false },
          ticks: { stroke: borderColor, width: 1, size: 6 },
          border: { stroke: borderColor, width: 1 },
        },
      ],
      series: [
        {},
        {
          label,
          stroke: lineColor,
          width: 3,
          spanGaps: false,
          paths: UPlot?.paths.spline?.(),
          points: { show: true, size: 7, width: 2, stroke: lineColor, fill: surfaceColor },
        },
        {
          label: t("realtime.targetLabel"),
          show: hasTargets,
          stroke: targetColor,
          width: 1.5,
          dash: [7, 7],
          spanGaps: true,
          points: { show: false },
        },
      ],
    };
  }

  function renderChart() {
    const UPlot = uplotRef.current;
    const host = hostRef.current;
    if (!hasValues) {
      destroyChartRef(chartRef);
      return;
    }
    if (!UPlot || !host) return;

    destroyChartRef(chartRef);

    const width = Math.max(host.clientWidth, 320);
    chartRef.current = new UPlot(buildOptions(width), chartData(), host);
  }

  // Mount: load uPlot, install the resize observer. (Runs once.)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const mod = (await import("uplot")) as unknown as { default?: typeof uPlot };
      if (cancelled) return;
      uplotRef.current = mod.default ?? (mod as unknown as typeof uPlot);
      setUplotReady(true);

      resizeObserverRef.current = new ResizeObserver(() => {
        const chart = chartRef.current;
        const host = hostRef.current;
        if (!chart || !host) return;
        chart.setSize({ width: Math.max(host.clientWidth, 320), height: chartHeight });
      });
      if (hostRef.current) resizeObserverRef.current.observe(hostRef.current);
    })();

    return () => {
      cancelled = true;
      resizeObserverRef.current?.disconnect();
      destroyChartRef(chartRef);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild whenever the inputs or theme tone change (mirrors the Svelte $effect).
  useEffect(() => {
    renderChart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [times, values, targetValues, tone, uplotReady, hasValues, hasTargets, t]);

  return (
    <section
      className="relative grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-[4.8rem_minmax(0,1fr)] sm:items-center sm:gap-2"
      aria-label={t("trend.chartLabel", { label })}
    >
      <div className="truncate text-sm font-bold leading-tight text-base-content">{label}</div>
      {hasValues ? (
        <div
          className="h-24 min-w-0 overflow-hidden rounded-field border border-base-300 bg-base-200 [&_.u-legend]:hidden [&_.u-title]:hidden [&_.uplot]:w-full [&_canvas]:block"
          ref={hostRef}
          aria-hidden="true"
        />
      ) : (
        <div
          className="grid h-24 min-w-0 place-items-center overflow-hidden rounded-field border border-base-300 bg-base-200 text-sm font-semibold text-base-content/55"
          role="status"
        >
          {t("trend.noReadings")}
        </div>
      )}
      {times.length > 0 && (
        <div className="sr-only">
          <table>
            <caption>{t("trend.chartLabel", { label })}</caption>
            <thead>
              <tr>
                <th scope="col">{t("trend.time")}</th>
                <th scope="col">{t("trend.reading")} ({unit})</th>
                {hasTargets && <th scope="col">{t("realtime.targetLabel")} ({unit})</th>}
              </tr>
            </thead>
            <tbody>
              {times.map((time, index) => (
                <tr key={index}>
                  <th scope="row">{time}</th>
                  <td>{Number.isFinite(values[index]) ? values[index] : "--"}</td>
                  {hasTargets && <td>{Number.isFinite(targetValues[index]) ? targetValues[index] : "--"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
