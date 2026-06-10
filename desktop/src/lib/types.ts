export type PageKey = 'connect' | 'realtime' | 'records' | 'preferences';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ConnectionKind = 'wifi' | 'bluetooth';
export type ConnectionState = 'disconnected' | 'discovering' | 'connecting' | 'connected' | 'failed';
export type SignalStrength = 'strong' | 'medium' | 'weak';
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

export interface DeviceState {
  connectionState: ConnectionState;
  connectionKind: ConnectionKind | null;
  name: string;
  serial: string;
  model: string;
  firmware: string;
  batteryPercent: number;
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

export interface RealtimeState {
  running: boolean;
  mode: string;
  runtimeSeconds: number;
  lastRuntimeSeconds: number;
  headline: string;
  headlineStatus: 'ok' | 'warn' | 'error' | 'idle';
  summary: string;
  metrics: RealtimeMetric[];
}

export interface TrendPoint {
  minute: string;
  depth: number;
  rate: number;
  tidalVolume: number;
  etco2: number | null;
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
  rawText: string;
  integrity: LogIntegrity;
}

export interface SettingsState {
  themeMode: ThemeMode;
  timeFormat: '24h' | '12h';
  etco2Unit: 'mmHg' | 'kPa';
  tidalVolumeUnit: 'mL';
  localCacheLabel: string;
}
