import type {
  InfusionMode,
  InfusionProgramStage,
  InfusionPumpTelemetry,
  InfusionSpecialState,
  MachineLog,
} from "./types";
import { AlarmLifecycle } from "./types";
import { infusionAlarmLevel, infusionAlarmSummary, infusionAlarmName } from "../protocol/infusion-protocol";

export const INFUSION_MODES: InfusionMode[] = [
  "dropRate",
  "volume",
  "weight",
  "drugLibrary",
  "program",
  "timeVolume",
  "neonatal",
  "micro",
];

export const INFUSION_MODE_LABELS: Record<InfusionMode, string> = {
  dropRate: "滴速模式",
  volume: "容量模式",
  weight: "体重模式",
  drugLibrary: "药物库模式",
  program: "编程模式",
  timeVolume: "时间总量模式",
  neonatal: "新生儿模式",
  micro: "微量模式",
};

export const INFUSION_SPECIAL_LABELS: Record<InfusionSpecialState, string> = {
  kvo: "KVO",
  bolus: "BOLUS",
  prime: "预充/快排",
};

export function createInfusionCurrentAlarm(
  faultCode: number,
  lastSync: string,
  receivedAt = new Date(),
): MachineLog | null {
  if (!Number.isInteger(faultCode) || faultCode <= 0 || faultCode > 20) return null;
  const event = infusionAlarmName(faultCode);
  return {
    id: `infusion-current-alarm-${faultCode}`,
    date: receivedAt.toLocaleDateString("zh-CN"),
    time: lastSync,
    level: infusionAlarmLevel(faultCode),
    module: "输液泵",
    event,
    summary: infusionAlarmSummary(faultCode),
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: 0x0200 + faultCode, arg0: 0, arg1: 0 },
  };
}

export const INFUSION_RUN_STATE_LABELS = {
  idle: "待机",
  running: "输液中",
  paused: "已暂停",
  fault: "故障",
} as const;

export type InfusionVisualizationMetrics = {
  dropsPerMinute: number;
  dropIntervalSeconds: number;
  completionPercentage: number;
  remainingVolumeMl: number;
};

export function calculateInfusionVisualization(
  telemetry: Pick<InfusionPumpTelemetry, "flowRateMlPerHour" | "dropFactorDropsPerMl" | "presetVolumeMl" | "accumulatedVolumeMl">,
): InfusionVisualizationMetrics {
  const flowRate = Math.max(0, telemetry.flowRateMlPerHour);
  const dropFactor = Math.max(0, telemetry.dropFactorDropsPerMl);
  const preset = Math.max(0, telemetry.presetVolumeMl);
  const accumulated = Math.min(preset, Math.max(0, telemetry.accumulatedVolumeMl));
  const dropsPerMinute = flowRate * dropFactor / 60;
  return {
    dropsPerMinute,
    dropIntervalSeconds: dropsPerMinute > 0 ? 60 / dropsPerMinute : 0,
    completionPercentage: preset > 0 ? accumulated / preset * 100 : 0,
    remainingVolumeMl: preset - accumulated,
  };
}

export function calculateProgramPresetVolume(stages: readonly InfusionProgramStage[]): number {
  return stages.reduce((total, stage) => total + Math.max(0, stage.volumeMl), 0);
}

export function calculateInfusionRemainingSeconds(
  telemetry: Pick<InfusionPumpTelemetry, "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl">,
): number | null {
  if (telemetry.flowRateMlPerHour <= 0) return null;
  const remaining = Math.max(0, telemetry.presetVolumeMl - telemetry.accumulatedVolumeMl);
  return Math.round(remaining / telemetry.flowRateMlPerHour * 3_600);
}

export function resolveInfusionRemainingSeconds(
  telemetry: Pick<InfusionPumpTelemetry, "remainingTimeSeconds" | "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl">,
): number | null {
  return telemetry.remainingTimeSeconds === null
    ? calculateInfusionRemainingSeconds(telemetry)
    : Math.max(0, telemetry.remainingTimeSeconds);
}

export function formatInfusionDuration(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds)) return "--:--:--";
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3_600);
  const minutes = Math.floor(safeSeconds % 3_600 / 60);
  const seconds = safeSeconds % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, "0")).join(":");
}

export function infusionModeSupportsDropRate(mode: InfusionMode): boolean {
  return !["weight", "drugLibrary", "program"].includes(mode);
}
