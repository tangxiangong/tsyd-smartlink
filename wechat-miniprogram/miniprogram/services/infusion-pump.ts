import type {
  InfusionMode,
  InfusionProgramStage,
  InfusionPumpTelemetry,
  InfusionSpecialState,
  MachineLog,
} from "./types";

export const INFUSION_PUMP_LOCAL_SESSION_ID = "local:infusion-pump";
export const INFUSION_PUMP_DEFAULT_MODEL = "TS-1003AH";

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

export const INFUSION_RUN_STATE_LABELS = {
  idle: "待机",
  running: "输液中",
  paused: "已暂停",
  fault: "故障",
} as const;

export const MOCK_INFUSION_PROGRAM_STAGES: InfusionProgramStage[] = [
  { id: 1, volumeMl: 50, durationSeconds: 1_800, flowRateMlPerHour: 100 },
  { id: 2, volumeMl: 60, durationSeconds: 3_600, flowRateMlPerHour: 60 },
  { id: 3, volumeMl: 70, durationSeconds: 3_600, flowRateMlPerHour: 70 },
  { id: 4, volumeMl: 80, durationSeconds: 4_800, flowRateMlPerHour: 60 },
  { id: 5, volumeMl: 80, durationSeconds: 5_760, flowRateMlPerHour: 50 },
  { id: 6, volumeMl: 70, durationSeconds: 6_300, flowRateMlPerHour: 40 },
  { id: 7, volumeMl: 50, durationSeconds: 6_000, flowRateMlPerHour: 30 },
  { id: 8, volumeMl: 40, durationSeconds: 7_200, flowRateMlPerHour: 20 },
];

export const MOCK_INFUSION_TELEMETRY: InfusionPumpTelemetry = {
  runState: "running",
  mode: "volume",
  specialState: null,
  flowRateMlPerHour: 60,
  dropFactorDropsPerMl: 20,
  presetVolumeMl: 500,
  accumulatedVolumeMl: 36.8,
  remainingTimeSeconds: 27_738,
  pressureKpa: 12,
  pressureScaleMaxKpa: 50,
  infusionSetBrand: "通盛易达",
  heaterSetTemperatureC: 37,
  heaterCurrentTemperatureC: 36.8,
  drugConcentrationMgPerMl: 1,
  doseRateMicrogramsPerKgMinute: 2,
  weightKg: 60,
  drug: "多巴胺",
  stageDelaySeconds: 300,
  currentStage: 2,
  totalInfusionTimeSeconds: 28_800,
  infusedTimeSeconds: 2_208,
  programStages: MOCK_INFUSION_PROGRAM_STAGES,
};

export const INFUSION_SPECIAL_STATE_MOCKS: Record<
  InfusionSpecialState,
  Pick<InfusionPumpTelemetry, "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl" | "remainingTimeSeconds">
> = {
  kvo: { flowRateMlPerHour: 5, presetVolumeMl: 10, accumulatedVolumeMl: 2.5, remainingTimeSeconds: null },
  bolus: { flowRateMlPerHour: 300, presetVolumeMl: 20, accumulatedVolumeMl: 5, remainingTimeSeconds: null },
  prime: { flowRateMlPerHour: 600, presetVolumeMl: 30, accumulatedVolumeMl: 0, remainingTimeSeconds: null },
};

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

export function calculateMockAccumulatedVolume(
  telemetry: Pick<InfusionPumpTelemetry, "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl">,
  elapsedSeconds: number,
): number {
  const preset = Math.max(0, telemetry.presetVolumeMl);
  const accumulated = Math.min(preset, Math.max(0, telemetry.accumulatedVolumeMl));
  return Math.min(
    preset,
    accumulated + Math.max(0, telemetry.flowRateMlPerHour) * Math.max(0, elapsedSeconds) / 3_600,
  );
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

export function createInfusionPumpMockLogs(): MachineLog[] {
  const rows: Array<[MachineLog["level"], string, string, string]> = [
    ["INFO", "系统", "设备启动", "输液泵完成启动并进入待机。"],
    ["INFO", "输液", "参数确认", "容量模式参数已确认。"],
    ["INFO", "加温", "加温启动", "加温目标温度设置为 37.0 ℃。"],
    ["INFO", "输液", "输液开始", "输液已按 60.0 mL/h 启动。"],
    ["WARN", "压力", "压力波动", "管路压力短时升高，请检查管路状态。"],
    ["INFO", "压力", "压力恢复", "管路压力已恢复至正常范围。"],
    ["INFO", "输液", "累计量更新", "累计输注量达到 20.0 mL。"],
    ["INFO", "加温", "温度稳定", "当前液体温度稳定在 36.8 ℃。"],
    ["WARN", "输液器", "滴速偏差", "检测到短时滴速偏差，请确认输液器安装。"],
    ["INFO", "输液器", "滴速恢复", "滴速已恢复至设定范围。"],
    ["INFO", "输液", "累计量更新", "累计输注量达到 36.8 mL。"],
    ["INFO", "系统", "状态同步", "当前设备状态已同步。"],
  ];
  return rows.map(([level, module, event, summary], index) => ({
    id: `infusion-local-${index + 1}`,
    date: "2026-08-27",
    time: `10:${String(index * 3).padStart(2, "0")}:00`,
    level,
    module,
    event,
    summary,
    integrity: "已校验",
    source: level === "WARN" || level === "ERROR" ? "realtime" : "stored",
  }));
}
