import { usePageVisible } from "../app-chrome/page-visibility";
import { useEffect, useId } from "react";
import { Canvas, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import type { TrendPoint } from "../../services/types";
import { useAppDarkTheme } from "../app-chrome/theme-context";
import "./metric-chart.css";

type ValueKey = "depth" | "rate" | "tidalVolume" | "etco2";
type TargetKey = "targetDepth" | "targetRate" | "targetTidalVolume";

interface Props {
  title: string;
  unit: string;
  valueKey: ValueKey;
  targetKey?: TargetKey;
  tone: "accent" | "info" | "ok" | "warn";
  points: TrendPoint[];
}

export function MetricChart({ title, unit, valueKey, targetKey, tone, points }: Props) {
  const reactId = useId();
  const canvasId = `metric-${valueKey}-${reactId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const dark = useAppDarkTheme();
  const visible = usePageVisible();
  const hasValues = points.some((point) => isNumber(point[valueKey]));

  useEffect(() => {
    if (!visible || !hasValues) return;
    const timer = setTimeout(() => draw(canvasId, points, valueKey, targetKey, tone, dark), 0);
    return () => clearTimeout(timer);
  }, [visible, canvasId, dark, hasValues, points, targetKey, tone, valueKey]);

  return (
    <View className={`chart-card chart-${tone}`}>
      <View className="chart-header">
        <Text className="chart-title">{title}</Text>
        <Text className="chart-unit">{unit}</Text>
      </View>
      {hasValues ? (
        <Canvas id={canvasId} canvasId={canvasId} type="2d" className="chart-canvas" />
      ) : (
        <View className="chart-empty">暂无有效读数</View>
      )}
    </View>
  );
}

function draw(
  id: string,
  points: TrendPoint[],
  valueKey: ValueKey,
  targetKey?: TargetKey,
  tone: Props["tone"] = "accent",
  dark = false,
): void {
  Taro.createSelectorQuery()
    .select(`#${id}`)
    .fields({ node: true, size: true })
    .exec((results) => {
      const result = results[0] as { node?: WechatMiniprogram.Canvas; width?: number; height?: number } | undefined;
      if (!result?.node || !result.width || !result.height) return;
      const canvas = result.node;
      const context = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
      const ratio = typeof wx.getWindowInfo === "function" ? wx.getWindowInfo().pixelRatio || 1 : 1;
      canvas.width = result.width * ratio;
      canvas.height = result.height * ratio;
      context.scale(ratio, ratio);
      renderChart(context, result.width, result.height, points, valueKey, targetKey, tone, dark);
    });
}

function renderChart(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  points: TrendPoint[],
  valueKey: ValueKey,
  targetKey?: TargetKey,
  tone: Props["tone"] = "accent",
  dark = false,
): void {
  const padding = { top: 14, right: 42, bottom: 28, left: 42 };
  const chartWidth = Math.max(1, width - padding.left - padding.right);
  const chartHeight = Math.max(1, height - padding.top - padding.bottom);
  const values = points.map((point) => point[valueKey]).filter(isNumber);
  const targets = targetKey ? points.map((point) => point[targetKey]) : [];
  const validTargets = targets.filter(isNumber);
  const markers = [...values, ...validTargets];
  const markerMin = Math.min(...markers);
  const markerMax = Math.max(...markers);
  const markerSpan = Math.max(markerMax - markerMin, Math.abs(markerMax || markerMin) * 0.04, 1);
  const min = markerMin - markerSpan * 0.2;
  const max = markerMax + markerSpan * 0.2;
  const range = max - min;
  const palette = dark
    ? { background: "#18363d", grid: "#385057", text: "#b6c9c6", target: "#b6c9c6" }
    : { background: "#f3f7f7", grid: "#dce7e8", text: "#5d6f73", target: "#5d6f73" };
  const lineColor = {
    accent: dark ? "#2bb6ac" : "#0e827d",
    info: dark ? "#7fb2ff" : "#2563eb",
    ok: dark ? "#56cf72" : "#15803d",
    warn: dark ? "#f0b84f" : "#b7791f",
  }[tone];

  context.clearRect(0, 0, width, height);
  context.fillStyle = palette.background;
  context.fillRect(0, 0, width, height);
  context.strokeStyle = palette.grid;
  context.lineWidth = 1;
  context.font = "12px sans-serif";
  context.fillStyle = palette.text;

  for (let index = 0; index <= 2; index += 1) {
    const y = padding.top + (chartHeight / 2) * index;
    const label = formatAxis(max - (range / 2) * index);
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right, y);
    context.stroke();
    context.textAlign = "left";
    context.fillText(label, 2, y + 3);
    context.textAlign = "right";
    context.fillText(label, width - 2, y + 3);
  }

  if (validTargets.length > 0) {
    context.setLineDash([4, 4]);
    context.strokeStyle = palette.target;
    context.lineWidth = 1.5;
    drawSeries(context, targets, points.length, padding, chartWidth, chartHeight, min, range, false, false);
    context.setLineDash([]);
  }

  context.strokeStyle = lineColor;
  context.fillStyle = palette.background;
  context.lineWidth = 2.5;
  drawSeries(
    context,
    points.map((point) => point[valueKey]),
    points.length,
    padding,
    chartWidth,
    chartHeight,
    min,
    range,
    true,
    true,
  );

  context.fillStyle = palette.text;
  context.font = "12px sans-serif";
  const tickIndexes = Array.from(new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]));
  tickIndexes.forEach((index) => {
    const point = points[index];
    if (!point) return;
    const x = padding.left + (chartWidth * index) / Math.max(1, points.length - 1);
    context.textAlign = index === 0 ? "left" : index === points.length - 1 ? "right" : "center";
    context.fillText(point.minute, x, height - 5);
  });
  context.textAlign = "left";
}

function drawSeries(
  context: CanvasRenderingContext2D,
  values: Array<number | null>,
  pointCount: number,
  padding: { top: number; left: number },
  chartWidth: number,
  chartHeight: number,
  min: number,
  range: number,
  showPoints: boolean,
  smooth: boolean,
): void {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let run: Array<{ x: number; y: number }> = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (run.length > 0) runs.push(run);
      run = [];
      return;
    }
    const x = padding.left + (chartWidth * index) / Math.max(1, pointCount - 1);
    const y = padding.top + chartHeight - ((value - min) / range) * chartHeight;
    run.push({ x, y });
  });
  if (run.length > 0) runs.push(run);

  for (const points of runs) {
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    for (let index = 0; index < points.length - 1; index += 1) {
      const previous = points[Math.max(0, index - 1)];
      const current = points[index];
      const next = points[index + 1];
      const following = points[Math.min(points.length - 1, index + 2)];
      if (smooth && points.length > 2) {
        context.bezierCurveTo(
          current.x + (next.x - previous.x) / 6,
          current.y + (next.y - previous.y) / 6,
          next.x - (following.x - current.x) / 6,
          next.y - (following.y - current.y) / 6,
          next.x,
          next.y,
        );
      } else {
        context.lineTo(next.x, next.y);
      }
    }
    context.stroke();
  }

  if (!showPoints) return;
  values.forEach((value, index) => {
    if (value === null) return;
    const x = padding.left + (chartWidth * index) / Math.max(1, pointCount - 1);
    const y = padding.top + chartHeight - ((value - min) / range) * chartHeight;
    context.beginPath();
    context.arc(x, y, 2.5, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  });
}

function isNumber(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

function formatAxis(value: number): string {
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}
