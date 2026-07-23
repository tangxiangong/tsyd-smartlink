import { decodeLogEventPayload, decodeStatusPayload, decodeStreamSamplePayload, decodeTargetsPayload } from "./ble-protocol";
import type { BleFrame } from "./ble-protocol";
import type { BleDevice, ConnectedDevice, DeviceStoreSnapshot, MachineLog, TrendPoint } from "./types";

type Listener = (snapshot: DeviceStoreSnapshot) => void;

const LOG_STORAGE_KEY = "mcc_machine_logs";
const THEME_STORAGE_KEY = "mcc_theme_mode";

const snapshot: DeviceStoreSnapshot = {
  connectionState: "disconnected",
  connectionLabel: "未连接",
  bluetoothLabel: "蓝牙未连接",
  deviceName: "TSYD CPR",
  firmware: "--",
  lastSync: "--",
  errorMessage: "",
  devices: [],
  connectedDevice: null,
  status: null,
  sample: null,
  targets: null,
  trendPoints: [],
  logs: [],
  themeMode: "light",
};

const listeners = new Set<Listener>();

export function hydrateStore() {
  const logs = wx.getStorageSync(LOG_STORAGE_KEY);
  const themeMode = wx.getStorageSync(THEME_STORAGE_KEY);
  snapshot.logs = Array.isArray(logs) ? logs : [];
  snapshot.themeMode = themeMode === "dark" || themeMode === "system" ? themeMode : "light";
  notify();
}

export function subscribeStore(listener: Listener): () => void {
  listeners.add(listener);
  listener({ ...snapshot });
  return () => {
    listeners.delete(listener);
  };
}

export function getStoreSnapshot(): DeviceStoreSnapshot {
  return {
    ...snapshot,
    devices: [...snapshot.devices],
    trendPoints: [...snapshot.trendPoints],
    logs: [...snapshot.logs],
  };
}

export function setThemeMode(themeMode: DeviceStoreSnapshot["themeMode"]) {
  snapshot.themeMode = themeMode;
  wx.setStorageSync(THEME_STORAGE_KEY, themeMode);
  notify();
}

export function setDiscovering() {
  snapshot.connectionState = "discovering";
  snapshot.connectionLabel = "正在发现";
  snapshot.bluetoothLabel = "蓝牙扫描中";
  snapshot.errorMessage = "";
  notify();
}

export function setDiscoveredDevices(devices: BleDevice[]) {
  snapshot.devices = devices;
  snapshot.connectionState = snapshot.connectedDevice ? "connected" : "disconnected";
  snapshot.connectionLabel = snapshot.connectedDevice ? "已连接" : "未连接";
  snapshot.bluetoothLabel = devices.length > 0 ? `发现 ${devices.length} 台蓝牙设备` : "未发现蓝牙设备";
  notify();
}

export function setConnecting(device: BleDevice) {
  snapshot.connectionState = "connecting";
  snapshot.connectionLabel = "连接中";
  snapshot.bluetoothLabel = "蓝牙连接中";
  snapshot.deviceName = device.alias;
  snapshot.errorMessage = "";
  clearTelemetry(false);
  notify();
}

export function setConnected(device: ConnectedDevice) {
  snapshot.connectionState = "connected";
  snapshot.connectionLabel = "已连接";
  snapshot.bluetoothLabel = "蓝牙已连接";
  snapshot.connectedDevice = device;
  snapshot.deviceName = device.alias;
  snapshot.firmware = device.firmware;
  snapshot.lastSync = nowTime();
  snapshot.errorMessage = "";
  snapshot.devices = snapshot.devices.map((item) => ({
    ...item,
    lastConnected: item.deviceId === device.deviceId,
  }));
  notify();
}

export function setDisconnected(label = "蓝牙已断开") {
  snapshot.connectionState = "disconnected";
  snapshot.connectionLabel = "未连接";
  snapshot.bluetoothLabel = label;
  snapshot.connectedDevice = null;
  clearTelemetry(false);
  notify();
}

export function setFailed(message: string) {
  snapshot.connectionState = "failed";
  snapshot.connectionLabel = "连接失败";
  snapshot.bluetoothLabel = "蓝牙连接失败";
  snapshot.errorMessage = message;
  snapshot.connectedDevice = null;
  clearTelemetry(false);
  notify();
}

export function handleBleFrame(frame: BleFrame) {
  if (frame.type === 0x04) {
    snapshot.status = decodeStatusPayload(frame.payload);
    snapshot.lastSync = nowTime();
    notify();
    return;
  }

  if (frame.type === 0x20) {
    snapshot.sample = decodeStreamSamplePayload(frame.payload);
    snapshot.lastSync = nowTime();
    appendTrendPoint();
    notify();
    return;
  }

  if (frame.type === 0x21) {
    snapshot.targets = decodeTargetsPayload(frame.payload);
    snapshot.lastSync = nowTime();
    notify();
    return;
  }

  if (frame.type === 0x30) {
    const log = decodeLogEventPayload(frame.payload);
    const receivedAt = new Date();
    const machineLog: MachineLog = {
      id: `ble-log-${receivedAt.getTime()}-${log.code}-${log.arg0}-${log.arg1}`,
      date: formatDate(receivedAt),
      time: formatTime(receivedAt),
      level: log.level,
      module: log.module,
      event: `事件 0x${hex16(log.code)}`,
      summary: log.summary,
      rawText: `${formatTime(receivedAt)} ${log.module} ${log.summary}`,
    };
    snapshot.logs = [machineLog, ...snapshot.logs].slice(0, 200);
    wx.setStorageSync(LOG_STORAGE_KEY, snapshot.logs);
    notify();
  }
}

export function clearLogs() {
  snapshot.logs = [];
  wx.setStorageSync(LOG_STORAGE_KEY, []);
  notify();
}

export function mergeHistoricalLogs(logs: MachineLog[]) {
  const liveIds = new Set(snapshot.logs.map((log) => log.id));
  snapshot.logs = [
    ...snapshot.logs,
    ...logs.filter((log) => !liveIds.has(log.id)),
  ]
    .sort((left, right) => `${right.date} ${right.time}`.localeCompare(`${left.date} ${left.time}`))
    .slice(0, 200);
  wx.setStorageSync(LOG_STORAGE_KEY, snapshot.logs);
  notify();
}

function clearTelemetry(shouldNotify: boolean) {
  snapshot.status = null;
  snapshot.sample = null;
  snapshot.targets = null;
  snapshot.trendPoints = [];
  if (shouldNotify) notify();
}

function appendTrendPoint() {
  const sample = snapshot.sample;
  const targets = snapshot.targets;
  if (!sample) return;

  const lastPoint = snapshot.trendPoints[snapshot.trendPoints.length - 1];
  const point: TrendPoint = {
    minute: formatMinute(new Date()),
    depth: sample.depthMm ?? lastPoint?.depth ?? 0,
    rate: sample.rateBpm ?? lastPoint?.rate ?? 0,
    tidalVolume: sample.tidalVolumeMl ?? lastPoint?.tidalVolume ?? 0,
    etco2: sample.etco2Mmhg ?? lastPoint?.etco2 ?? null,
    targetDepth: targets?.targetDepthMm ?? lastPoint?.targetDepth ?? null,
    targetRate: targets?.targetRateBpm ?? lastPoint?.targetRate ?? null,
    targetTidalVolume: targets?.targetTidalVolumeMl ?? lastPoint?.targetTidalVolume ?? null,
    anomaly: sample.flags === 0 ? undefined : `标志 0x${sample.flags.toString(16).toUpperCase()}`,
  };
  snapshot.trendPoints = [...snapshot.trendPoints.slice(-59), point];
}

function notify() {
  const next = getStoreSnapshot();
  listeners.forEach((listener) => listener(next));
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function nowTime(): string {
  return formatTime(new Date());
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatMinute(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function hex16(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}
