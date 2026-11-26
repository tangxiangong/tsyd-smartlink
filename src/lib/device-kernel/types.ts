import type { InjectionPatch } from "../injection-protocol";
import type { Locale } from "../i18n";
import type {
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  ConnectionKind,
  ConnectionState,
  LogStorageInfo,
  MachineLog,
} from "../types";
import type { InfusionTelemetryPatch } from "../infusion-protocol";

export type DeviceProfile = {
  sessionId: string;
  transport: ConnectionKind;
  address: string;
  trustedDeviceId: string | null;
  alias: string;
  advertisedName: string;
  protocolVersion: string;
  profileId: number;
  firmware: string;
  productNumber: string | null;
};

export type DeviceEvent =
  | { type: "injection"; payload: InjectionPatch; receivedAt: Date }
  | { type: "status"; payload: BleStatusEvent; receivedAt: Date }
  | { type: "sample"; payload: BleStreamSampleEvent; receivedAt: Date }
  | { type: "targets"; payload: BleTargetsEvent; receivedAt: Date }
  | { type: "log"; payload: BleLogEvent; receivedAt: Date }
  | { type: "infusion"; payload: InfusionTelemetryPatch; receivedAt: Date }
  | { type: "history"; payload: MachineLog[]; receivedAt: Date }
  | {
      type: "log-storage";
      payload: { status: LogStorageStatus; info: LogStorageInfo | null };
      receivedAt: Date;
    };

/** 设备日志占用查询的生命周期，界面据此在读取中显示骨架条。 */
export type LogStorageStatus = "loading" | "ready" | "failed";

export type DeviceSummary = {
  runState: "idle" | "running" | "paused" | "fault" | "unknown";
  batteryPercent: number | null;
  alarmCount: number;
  lastSync: string;
};

export type DeviceModuleUpdate = {
  state: unknown;
  summary: DeviceSummary;
};

export type DeviceAlarmSnapshot = {
  logs: MachineLog[];
  currentAlarm: MachineLog | null;
  currentAlarms?: readonly MachineLog[];
};

/**
 * Runtime extension point for a device model. This is the TypeScript equivalent
 * of a trait: transport/session code only depends on this contract.
 */
export interface DeviceModule {
  readonly id: string;
  matches(profile: DeviceProfile): boolean;
  displayName(profile: DeviceProfile, locale: Locale): string;
  createInitialState(): DeviceModuleUpdate;
  reduce(state: unknown, event: DeviceEvent): DeviceModuleUpdate;
  refresh?(state: unknown, receivedAt: Date): DeviceModuleUpdate;
  logs(state: unknown): MachineLog[];
  alarms?(state: unknown, locale: Locale): DeviceAlarmSnapshot;
}

export type DeviceSession = {
  profile: DeviceProfile;
  moduleId: string;
  connectionState: ConnectionState;
  moduleState: unknown;
  summary: DeviceSummary;
};
