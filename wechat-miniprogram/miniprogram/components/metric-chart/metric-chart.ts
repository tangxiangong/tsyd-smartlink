import type { TrendPoint } from "../../services/types";

type ValueKey = "depth" | "rate" | "tidalVolume" | "etco2";
type TargetKey = "targetDepth" | "targetRate" | "targetTidalVolume" | "";

Component({
  properties: {
    title: {
      type: String,
      value: "",
    },
    unit: {
      type: String,
      value: "",
    },
    valueKey: {
      type: String,
      value: "depth",
    },
    targetKey: {
      type: String,
      value: "",
    },
    points: {
      type: Array,
      value: [],
      observer() {
        this.scheduleDraw();
      },
    },
  },
  lifetimes: {
    ready() {
      this.scheduleDraw();
    },
  },
  methods: {
    scheduleDraw() {
      setTimeout(() => {
        this.draw();
      }, 0);
    },

    draw() {
      const query = this.createSelectorQuery();
      query
        .select("#metricCanvas")
        .fields({ node: true, size: true })
        .exec((res: Array<{ node?: WechatMiniprogram.Canvas; width: number; height: number }>) => {
          const result = res[0];
          if (!result?.node || !result.width || !result.height) return;

          const canvas = result.node;
          const ctx = canvas.getContext("2d");
          const pixelRatio = typeof wx.getWindowInfo === "function" ? wx.getWindowInfo().pixelRatio || 1 : 1;
          canvas.width = result.width * pixelRatio;
          canvas.height = result.height * pixelRatio;
          ctx.scale(pixelRatio, pixelRatio);
          drawChart(
            ctx,
            result.width,
            result.height,
            this.data.points as TrendPoint[],
            this.data.valueKey as ValueKey,
            this.data.targetKey as TargetKey,
          );
        });
    },
  },
});

function drawChart(
  ctx: any,
  width: number,
  height: number,
  points: TrendPoint[],
  valueKey: ValueKey,
  targetKey: TargetKey,
) {
  const padding = { top: 14, right: 12, bottom: 22, left: 32 };
  const chartWidth = Math.max(1, width - padding.left - padding.right);
  const chartHeight = Math.max(1, height - padding.top - padding.bottom);
  const values = points.map((point) => valueFor(point, valueKey)).filter((value): value is number => value !== null);
  const targetValues = points.map((point) => targetValueFor(point, targetKey));
  const validTargetValues = targetValues.filter((value): value is number => value !== null);
  const maxValue = Math.max(1, ...values, ...validTargetValues);
  const minValue = Math.min(0, ...values, ...validTargetValues);
  const range = Math.max(1, maxValue - minValue);

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = "#e4ece9";
  ctx.lineWidth = 1;
  ctx.font = "10px sans-serif";
  ctx.fillStyle = "#7a8a8e";

  for (let i = 0; i <= 3; i += 1) {
    const y = padding.top + (chartHeight / 3) * i;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();

    const labelValue = maxValue - (range / 3) * i;
    ctx.fillText(formatAxis(labelValue), 2, y + 3);
  }

  if (validTargetValues.length > 0) {
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "#d79a25";
    ctx.beginPath();
    let targetStarted = false;
    targetValues.forEach((target, index) => {
      if (target === null) {
        targetStarted = false;
        return;
      }

      const x = padding.left + (chartWidth * index) / Math.max(1, points.length - 1);
      const y = yForValue(target, minValue, range, padding.top, chartHeight);
      if (!targetStarted) {
        ctx.moveTo(x, y);
        targetStarted = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (points.length === 0) {
    ctx.fillStyle = "#8a989c";
    ctx.font = "13px sans-serif";
    ctx.fillText("等待实时数据", padding.left + 8, padding.top + chartHeight / 2);
    return;
  }

  ctx.strokeStyle = "#0d6b68";
  ctx.lineWidth = 2;
  ctx.beginPath();
  let started = false;

  points.forEach((point, index) => {
    const value = valueFor(point, valueKey);
    if (value === null) {
      started = false;
      return;
    }

    const x = padding.left + (chartWidth * index) / Math.max(1, points.length - 1);
    const y = yForValue(value, minValue, range, padding.top, chartHeight);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.stroke();

  const latest = points[points.length - 1];
  if (latest) {
    ctx.fillStyle = "#15363d";
    ctx.font = "11px sans-serif";
    ctx.fillText(latest.minute, Math.max(padding.left, width - padding.right - 44), height - 6);
  }
}

function valueFor(point: TrendPoint, key: ValueKey): number | null {
  return point[key] ?? null;
}

function targetValueFor(point: TrendPoint, key: TargetKey): number | null {
  if (!key) return null;
  return point[key] ?? null;
}

function yForValue(value: number, minValue: number, range: number, top: number, chartHeight: number): number {
  return top + chartHeight - ((value - minValue) / range) * chartHeight;
}

function formatAxis(value: number): string {
  if (value >= 100) return value.toFixed(0);
  return value.toFixed(1);
}
