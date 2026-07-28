import { useEffect, useId } from "react";
import { Canvas, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import type { TrendPoint } from "../../services/types";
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

  useEffect(() => {
    const timer = setTimeout(() => draw(canvasId, points, valueKey, targetKey), 0);
    return () => clearTimeout(timer);
  }, [canvasId, points, targetKey, valueKey]);

  return (
    <View className={`chart-card chart-${tone}`}>
      <View className="chart-header">
        <Text className="chart-title">{title}</Text>
        <Text className="chart-unit">{unit}</Text>
      </View>
      <Canvas id={canvasId} canvasId={canvasId} type="2d" className="chart-canvas" />
    </View>
  );
}

function draw(
  id: string,
  points: TrendPoint[],
  valueKey: ValueKey,
  targetKey?: TargetKey,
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
      renderChart(context, result.width, result.height, points, valueKey, targetKey);
    });
}

function renderChart(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  points: TrendPoint[],
  valueKey: ValueKey,
  targetKey?: TargetKey,
): void {
  const padding = { top: 12, right: 10, bottom: 21, left: 34 };
  const chartWidth = Math.max(1, width - padding.left - padding.right);
  const chartHeight = Math.max(1, height - padding.top - padding.bottom);
  const values = points.map((point) => point[valueKey]).filter(isNumber);
  const targets = targetKey ? points.map((point) => point[targetKey]) : [];
  const validTargets = targets.filter(isNumber);
  const max = Math.max(1, ...values, ...validTargets);
  const min = Math.min(0, ...values, ...validTargets);
  const range = Math.max(1, max - min);

  context.clearRect(0, 0, width, height);
  context.fillStyle = "#f7fafa";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "#dfe9ea";
  context.lineWidth = 1;
  context.font = "10px sans-serif";
  context.fillStyle = "#6d7f82";

  for (let index = 0; index <= 3; index += 1) {
    const y = padding.top + (chartHeight / 3) * index;
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right, y);
    context.stroke();
    context.fillText(formatAxis(max - (range / 3) * index), 2, y + 3);
  }

  if (validTargets.length > 0) {
    context.setLineDash([4, 4]);
    context.strokeStyle = "#d79a25";
    drawSeries(context, targets, points.length, padding, chartWidth, chartHeight, min, range);
    context.setLineDash([]);
  }

  context.strokeStyle = "#0e827d";
  context.lineWidth = 2;
  drawSeries(
    context,
    points.map((point) => point[valueKey]),
    points.length,
    padding,
    chartWidth,
    chartHeight,
    min,
    range,
  );

  const latest = points[points.length - 1];
  if (latest) {
    context.fillStyle = "#52676a";
    context.font = "10px sans-serif";
    context.fillText(latest.minute, Math.max(padding.left, width - padding.right - 48), height - 5);
  }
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
): void {
  context.beginPath();
  let started = false;
  values.forEach((value, index) => {
    if (value === null) {
      started = false;
      return;
    }
    const x = padding.left + (chartWidth * index) / Math.max(1, pointCount - 1);
    const y = padding.top + chartHeight - ((value - min) / range) * chartHeight;
    if (started) context.lineTo(x, y);
    else {
      context.moveTo(x, y);
      started = true;
    }
  });
  context.stroke();
}

function isNumber(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}

function formatAxis(value: number): string {
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}
