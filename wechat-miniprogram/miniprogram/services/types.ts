import type { CprMode, LogEventPayload, RunState, StreamSamplePayload, TargetsPayload } from "./ble-protocol";

export type PageKey = "connect" | "realtime" | "records" | "preferences";
export type ConnectionState = "disconnected" | "discovering" | "connecting" | "connected" | "failed";

export interface BleDevice {
  deviceId: string;
  advertisedName: string;
  alias: string;
  rssi: number | null;
  lastConnected: boolean;
}

export interface ConnectedDevice {
  deviceId: string;
  alias: string;
  advertisedName: string;
  protocolVersion: number;
  modelId: number;
  firmware: string;
}

export interface StatusEvent {
  state: RunState;
  mode: CprMode;
  runtimeSeconds: number;
  batteryPercent: number | null;
  faultCode: number;
}

export interface MachineLog {
  id: string;
  date: string;
  time: string;
  level: LogEventPayload["level"];
  module: LogEventPayload["module"];
  event: string;
  summary: string;
  rawText: string;
}

export interface TrendPoint {
  minute: string;
  depth: number;
  rate: number;
  tidalVolume: number;
  etco2: number | null;
  targetDepth: number | null;
  targetRate: number | null;
  targetTidalVolume: number | null;
  anomaly?: string;
}

export interface DeviceStoreSnapshot {
  connectionState: ConnectionState;
  connectionLabel: string;
  bluetoothLabel: string;
  deviceName: string;
  firmware: string;
  lastSync: string;
  errorMessage: string;
  devices: BleDevice[];
  connectedDevice: ConnectedDevice | null;
  status: StatusEvent | null;
  sample: StreamSamplePayload | null;
  targets: TargetsPayload | null;
  trendPoints: TrendPoint[];
  logs: MachineLog[];
  themeMode: "light" | "dark" | "system";
}
