import type { InjectionLogDetail } from "./injection-log";
import type { MobileWifiProvisioning } from "./wifi-onboarding-client";

export type PageKey = 'overview' | 'device' | 'settings';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ConnectionKind = 'wifi' | 'bluetooth' | 'serial';
export type ConnectionState = 'disconnected' | 'discovering' | 'connecting' | 'connected' | 'failed';
export type SignalStrength = 'strong' | 'medium' | 'weak';
export type BatteryChargeState = 'notCharging' | 'charging' | 'complete';
export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';
export type LogIntegrity = '已校验' | '未校验' | '需复核';

export interface WirelessDevice {
  id: string;
  name: string;
  serial: string;
  kind: ConnectionKind;
  signal: SignalStrength;
  lastConnected: boolean;
  hint: string;
}

export interface TrustedBleDevice {
  peripheralId: string;
  advertisedName: string;
  alias: string;
  lastConnectedAt: string;
  trusted: boolean;
}

export interface BleDevice {
  peripheralId: string;
  advertisedName: string;
  alias?: string;
  rssi?: number;
  lastConnected: boolean;
  trusted: boolean;
  mobileWifiProvisioning?: MobileWifiProvisioning;
}

export interface BleConnectedDevice {
  /** 本次物理连接的标识，供同地址重连时核对事件。 */
  connectionId: string;
  peripheralId: string;
  alias: string;
  advertisedName: string;
  protocolVersion: string;
  profileId: number;
  firmware: string;
  productNumber: string | null;
  model: string;
}

export interface WifiConnectedDevice {
  /** 本次物理连接的标识，供同地址重连时核对事件。 */
  connectionId: string;
  endpoint: string;
  protocolVersion: string;
  profileId: number;
  firmware: string;
  productNumber: string | null;
  model: string;
}

export interface TrustedWifiDevice {
  deviceId: string;
  advertisedName: string;
  alias: string;
  endpoint: string;
  productNumber: string | null;
  profileId: number | null;
  lastConnectedAt: string;
  trusted: boolean;
}

export interface LanWifiDevice {
  deviceId: string;
  advertisedName: string;
  endpoint: string;
  productNumber: string | null;
  firmware: string;
  profileId: number;
  trusted: boolean;
  alias: string | null;
  model: string;
}

export type TrustedWifiConnectResult =
  | "connected"
  | "pairing-required"
  | "failed";

export interface BleWifiNetwork {
  ssid: string;
  rssi: number;
  channel: number;
  security: number;
}

export interface CurrentWifiNetwork {
  ssid: string;
  canShareCredentials: boolean;
  passwordRequired?: boolean;
}

export interface BleConnectionStateEvent {
  /** 本次物理连接的标识，供同地址重连时核对事件。 */
  connectionId: string | null;
  state: 'connecting' | 'connected' | 'closing' | 'disconnected' | 'warning' | 'error';
  peripheralId: string | null;
  message: string | null;
  reason?: SessionCloseReason | null;
}

export interface WifiConnectionStateEvent {
  /** 本次物理连接的标识，供同地址重连时核对事件。 */
  connectionId: string | null;
  state: 'connecting' | 'connected' | 'closing' | 'disconnected' | 'warning' | 'error';
  endpoint: string | null;
  message: string | null;
  reason?: SessionCloseReason | null;
}

export type SessionCloseReason =
  | "shutdown"
  | "bluetoothDisabled"
  | "wifiDisabled"
  | "radioRestart"
  | "linkLost";

export function isBleConnectionTerminalState(state: BleConnectionStateEvent["state"]): boolean {
  return state === "disconnected";
}

export interface BleStatusEvent {
  sessionId: string;
  state: 'idle' | 'running' | 'paused' | 'fault';
  mode: 'unknown' | 'continuousCompression' | 'continuousVentilation' | '15:2' | '30:2' | '50:2' | 'ccv' | 'child';
  runtimeSeconds: number;
  batteryPercent: number | null;
  faultCode: number;
  chargeState: BatteryChargeState;
}

export interface UsageTimeDetails {
  /** UTC+8 calendar day number since 1970-01-01, oldest day first. */
  firstDay: number;
  status: "loading" | "ready" | "storageError";
  totalSeconds: number | null;
  daySeconds: Array<number | null>;
}

export interface BatteryDetails {
  stateOfHealthPercent: number | null;
  cycleCount: number | null;
  remainingCapacityMah: number | null;
  fullChargeCapacityMah: number | null;
}

export interface BleStreamSampleEvent {
  sessionId: string;
  /** 设备最近完整按压周期的实际峰值；周期之间保持，尚无有效周期时为 null。 */
  depthMm: number | null;
  rateBpm: number | null;
  tidalVolumeMl: number | null;
  etco2Mmhg: number | null;
  respirationRateBpm: number | null;
  spo2Percent: number | null;
  pulseRateBpm: number | null;
  flags: number;
}

export interface BleTargetsEvent {
  sessionId: string;
  targetDepthMm: number | null;
  targetRateBpm: number | null;
  targetTidalVolumeMl: number | null;
}

export enum AlarmLifecycle {
  Active = "active",
  Transient = "transient",
}

export interface BleLogEvent {
  sessionId: string;
  level: LogLevel;
  module: string;
  eventName: string;
  code: number;
  arg0: number;
  arg1: number;
  summary: string;
  alarmLifecycle: AlarmLifecycle.Transient;
}

export interface HistoricalLogRecord {
  dateYyyymmdd: number;
  recordIndex: number;
  timestampSec: number;
  level: LogLevel;
  module: string;
  eventName: string;
  code: number;
  arg0: number;
  arg1: number;
  summary: string;
  /** Profile 3 record detail page values. */
  injection?: InjectionLogDetail | null;
}

export type HistoryCursor = {
  dayIndex: number;
  recordOffset: number;
  dateYyyymmdd?: number | null;
  snapshotRecordCount?: number | null;
  beforeDateYyyymmdd?: number | null;
};
export type HistoryFilters = {
  startDate: string; endDate: string; level: string;
  moduleId?: number; eventCode?: number;
};
export type HistoryPage = {
  records: HistoricalLogRecord[];
  nextCursor: HistoryCursor | null;
  scannedRecords: number;
  countedRecords?: number | null;
};

/** 设备日志分区占用的原始上报值；字节换算与分段留给 `log-storage.ts`。 */
export interface LogStorageInfo {
  online: boolean;
  mounted: boolean;
  hadWriteError: boolean;
  capacityBytes: number;
  totalRecords: number;
  recordSlotSize: number;
  totalDays: number;
  /** 按日志模块分类的条数，下标 `i` 对应 `moduleId = i + 1`。 */
  moduleRecords: number[];
}

export interface DeviceState {
  connectionState: ConnectionState;
  connectionKind: ConnectionKind | null;
  name: string;
  serial: string;
  model: string;
  firmware: string;
  batteryPercent: number | null;
  lastSync: string;
  wifiLabel: string;
  bluetoothLabel: string;
}

export interface RealtimeMetric {
  id: 'depth' | 'rate' | 'tidalVolume' | 'etco2';
  label: string;
  value: string;
  unit: string;
  target?: string;
  status: 'ok' | 'warn' | 'invalid';
  helper: string;
}

export interface RealtimeFault {
  code: number;
  title: string;
  detail: string;
}

export interface RealtimeState {
  runState: 'idle' | 'running' | 'paused' | 'fault' | null;
  running: boolean;
  mode: string;
  runtimeSeconds: number | null;
  headline: string;
  headlineStatus: 'ok' | 'warn' | 'error' | 'idle';
  fault: RealtimeFault | null;
  metrics: RealtimeMetric[];
}

export interface TrendPoint {
  minute: string;
  depth: number | null;
  rate: number | null;
  tidalVolume: number | null;
  etco2: number | null;
  targetDepth: number | null;
  targetRate: number | null;
  targetTidalVolume: number | null;
  anomaly?: string;
}

export interface MachineLog {
  id: string;
  date: string;
  time: string;
  level: LogLevel;
  module: string;
  event: string;
  summary: string;
  integrity: LogIntegrity;
  source?: "realtime" | "stored";
  alarmLifecycle?: AlarmLifecycle;
  history?: {
    dateYyyymmdd: number;
    recordIndex: number;
    timestampSec: number;
  };
  deviceEvent?: {
    code: number;
    arg0: number;
    arg1: number;
  };
}

export interface SettingsState {
  themeMode: ThemeMode;
  timeFormat: '24h' | '12h';
  etco2Unit: 'mmHg' | 'kPa';
  tidalVolumeUnit: 'mL';
  localCacheLabel: string;
}

export function shouldApplyBleScanResult(
  connectionKind: ConnectionKind,
  requestId: number,
  activeRequestId: number,
): boolean {
  return connectionKind === "bluetooth" && requestId === activeRequestId;
}
