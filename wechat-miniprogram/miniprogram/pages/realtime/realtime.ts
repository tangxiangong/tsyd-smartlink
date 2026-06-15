import { getStoreSnapshot, subscribeStore } from "../../services/device-store";
import type { DeviceStoreSnapshot } from "../../services/types";

Page({
  data: {
    snapshot: getStoreSnapshot(),
    statusClass: "idle",
    headline: "待机中",
    summary: "等待蓝牙状态。",
    modeLabel: "待机",
    runtimeText: "00:00",
    metrics: [] as Array<{ id: string; label: string; value: string; unit: string; helper: string; target: string | null }>,
    recentLogs: [] as DeviceStoreSnapshot["logs"],
  },

  onLoad() {
    this.unsubscribe = subscribeStore((snapshot) => {
      this.setData({
        snapshot,
        ...deriveRealtime(snapshot),
      });
    });
  },

  onUnload() {
    this.unsubscribe?.();
  },

  goConnect() {
    wx.redirectTo({ url: "/pages/connect/connect" });
  },

  unsubscribe: undefined as undefined | (() => void),
});

function deriveRealtime(snapshot: DeviceStoreSnapshot) {
  const status = snapshot.status;
  const sample = snapshot.sample;
  const targets = snapshot.targets;
  const headline =
    status?.state === "fault" ? "设备故障" : status?.state === "paused" ? "运行暂停" : status?.state === "running" ? "运行正常" : "待机中";
  const summary = status
    ? status.state === "fault"
      ? `故障代码 0x${status.faultCode.toString(16).toUpperCase().padStart(4, "0")}`
      : status.batteryPercent === null
        ? "实时数据接收中"
        : `实时数据接收中，电量 ${status.batteryPercent}%`
    : "等待蓝牙状态。";

  return {
    headline,
    statusClass: status?.state ?? "idle",
    summary,
    modeLabel: modeLabel(status?.mode ?? "unknown"),
    runtimeText: formatRuntime(status?.runtimeSeconds ?? 0),
    recentLogs: snapshot.logs.slice(0, 3),
    metrics: [
      {
        id: "depth",
        label: "按压深度",
        value: formatMetric(sample?.depthMm ?? null, 1),
        unit: "mm",
        helper: sample?.depthMm === null || sample?.depthMm === undefined ? "等待数据" : "实时接收",
        target: formatTarget(targets?.targetDepthMm, "mm", 1),
      },
      {
        id: "rate",
        label: "按压频率",
        value: formatMetric(sample?.rateBpm ?? null, 1),
        unit: "bpm",
        helper: sample?.rateBpm === null || sample?.rateBpm === undefined ? "等待数据" : "实时接收",
        target: formatTarget(targets?.targetRateBpm, "bpm", 1),
      },
      {
        id: "tidalVolume",
        label: "潮气量",
        value: formatMetric(sample?.tidalVolumeMl ?? null, 0),
        unit: "mL",
        helper: sample?.tidalVolumeMl === null || sample?.tidalVolumeMl === undefined ? "等待数据" : "实时接收",
        target: formatTarget(targets?.targetTidalVolumeMl, "mL", 0),
      },
      {
        id: "etco2",
        label: "EtCO₂",
        value: formatMetric(sample?.etco2Mmhg ?? null, 1),
        unit: "mmHg",
        helper: sample?.etco2Mmhg === null || sample?.etco2Mmhg === undefined ? "等待数据" : "实时接收",
        target: null,
      },
    ],
  };
}

function formatMetric(value: number | null, fractionDigits: number): string {
  if (value === null) return "--";
  return value.toFixed(fractionDigits).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function formatTarget(value: number | null | undefined, unit: string, fractionDigits: number): string | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  return `${formatMetric(value, fractionDigits)} ${unit}`;
}

function formatRuntime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return `${minutes.toString().padStart(2, "0")}:${remain.toString().padStart(2, "0")}`;
}

function modeLabel(mode: string): string {
  switch (mode) {
    case "continuousCompression":
      return "持续按压";
    case "continuousVentilation":
      return "持续通气";
    case "15:2":
    case "30:2":
    case "50:2":
      return mode;
    case "ccv":
      return "CCV";
    case "child":
      return "儿童";
    default:
      return "待机";
  }
}
