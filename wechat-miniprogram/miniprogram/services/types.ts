import type { InjectionLogDetail } from "../protocol/injection-log";
import type { InjectionState } from "../protocol/injection-protocol";
export type ConnectionKind = "wifi" | "bluetooth";
export type ConnectionState = "disconnected" | "discovering" | "connecting" | "connected" | "failed";
export type LogLevel = "INFO" | "WARN" | "ERROR" | "DEBUG";
export type LogIntegrity = "已校验" | "未校验" | "需复核";
export type RunState = "idle" | "running" | "paused" | "fault";
export type BatteryChargeState = "notCharging" | "charging" | "complete";
export type CprMode =
  | "unknown"
  | "continuousCompression"
  | "continuousVentilation"
  | "15:2"
  | "30:2"
  | "50:2"
  | "ccv"
  | "child";

export type InfusionMode =
  | "dropRate"
  | "volume"
  | "weight"
  | "drugLibrary"
  | "program"
  | "timeVolume"
  | "neonatal"
  | "micro";

export type InfusionSpecialState = "kvo" | "bolus" | "prime";

export interface InfusionProgramStage {
  id: number;
  volumeMl: number;
  durationSeconds: number;
  flowRateMlPerHour: number;
}

export interface InfusionPumpTelemetry {
  runState: RunState;
  mode: InfusionMode;
  specialState: InfusionSpecialState | null;
  runtimeSeconds: number;
  batteryPercent: number | null;
  faultCode: number;
  chargeState: BatteryChargeState;
  flowRateMlPerHour: number;
  dropFactorDropsPerMl: number;
  presetVolumeMl: number;
  accumulatedVolumeMl: number;
  remainingTimeSeconds: number | null;
  pressureKpa: number | null;
  pressureScaleMaxKpa: number;
  infusionSetBrand: string;
  heaterSetTemperatureC: number | null;
  heaterCurrentTemperatureC: number | null;
  drugConcentrationMgPerMl: number | null;
  doseRateMicrogramsPerKgMinute: number | null;
  weightKg: number | null;
  drug: string;
  stageDelaySeconds: number | null;
  currentStage: number;
  configuredStages: number;
  totalInfusionTimeSeconds: number | null;
  infusedTimeSeconds: number | null;
  programStages: InfusionProgramStage[];
}

export interface BleDevice {
  peripheralId: string;
  advertisedName: string;
  alias?: string;
  rssi?: number;
  lastConnected: boolean;
  trusted: boolean;
}

export interface DeviceProfile {
  sessionId: string;
  transport: ConnectionKind;
  address: string;
  alias: string;
  advertisedName: string;
  protocolVersion: string;
  profileId: number;
  firmware: string;
  productNumber: string | null;
}

export interface StatusEvent {
  sessionId: string;
  state: RunState;
  mode: CprMode;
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

export interface StreamSampleEvent {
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

export interface TargetsEvent {
  sessionId: string;
  targetDepthMm: number | null;
  targetRateBpm: number | null;
  targetTidalVolumeMl: number | null;
}

export enum AlarmLifecycle {
  Active = "active",
  Transient = "transient",
}

export interface LogEvent {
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
  profileId?: number;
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

export interface HistoryCursor {
  dayIndex: number;
  recordOffset: number;
  dateYyyymmdd?: number | null;
  snapshotRecordCount?: number | null;
  beforeDateYyyymmdd?: number | null;
}

export interface HistoryFilters {
  startDate: string;
  endDate: string;
  level: LogLevel | "all";
  moduleId?: number;
  eventCode?: number;
}

export interface HistoryPage {
  records: HistoricalLogRecord[];
  nextCursor: HistoryCursor | null;
  scannedRecords: number;
  countedRecords?: number | null;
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

/** 设备日志占用查询的生命周期，界面据此在读取中显示骨架条。 */
export type LogStorageStatus = "loading" | "ready" | "failed";

export interface DeviceSession {
  /** Identity of this connection instance, even when it reconnects at the same address. */
  connectionId: number;
  injectionTelemetry?: InjectionState | null;
  profile: DeviceProfile;
  connectionState: ConnectionState;
  status: StatusEvent | null;
  sample: StreamSampleEvent | null;
  targets: TargetsEvent | null;
  points: TrendPoint[];
  liveLogs: MachineLog[];
  storedLogs: MachineLog[];
  logStorage: LogStorageInfo | null;
  logStorageStatus: LogStorageStatus;
  lastSync: string;
  /** Arrival time of the last telemetry sample, used for Wi-Fi staleness. */
  lastSampleAtMs: number | null;
  /** Arrival time of the last sample that actually carried SpO2 or pulse rate. */
  lastPulseOxSampleAtMs: number | null;
  /** Reserved for the infusion-pump profile decoder. */
  infusionTelemetry?: InfusionPumpTelemetry | null;
  infusionGeneration?: number | null;
  infusionTextAssemblies?: Partial<Record<
    "infusionSetBrand" | "drug",
    { total: number; bytes: number[]; received: boolean[] }
  >>;
}

export interface WifiNetwork {
  ssid: string;
  rssi: number;
  channel: number;
  security: number;
}

export interface WifiProvisionResult {
  host: string;
  port: number;
}

export interface AppSnapshot {
  sessions: DeviceSession[];
  activeSessionId: string | null;
  devices: BleDevice[];
  connectionKind: ConnectionKind;
  connectionState: ConnectionState;
  connectionError: string;
  sessionNotice: string;
}
