import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import AppIcon from "$lib/components/AppIcon";
import BatteryIndicator from "$lib/components/BatteryIndicator";
import DeviceVersionInfo from "$lib/components/DeviceVersionInfo";
import LogsPage from "$lib/components/LogsPage";
import type {
  DeviceEvent,
  DeviceModule,
  DeviceModuleUpdate,
  DeviceModuleViewProps,
  DeviceSummary,
} from "$lib/device-kernel";
import {
  INFUSION_PUMP_MODELS,
  infusionPumpModelName,
} from "$lib/device-identification";
import type { I18nKey, Locale } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import { loadBleHistoryPage, loadBleLogStorage } from "$lib/ble-client";
import { loadWifiHistoryPage, loadWifiLogStorage } from "$lib/wifi-client";
import {
  countMatchingHistoryRecords,
  historicalLogToMachineLog,
  historyFiltersActive,
  loadMatchingHistoryPage,
  machineLogMatchesKeyword,
} from "$lib/historical-logs";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
import {
  appendInfusionTextChunk,
  infusionAlarmLevel,
  infusionAlarmName,
  type InfusionTextAssembly,
  type InfusionTextChunk,
} from "$lib/infusion-protocol";
import type { HistoryCursor, HistoryFilters, HistoryPage, LogStorageInfo, MachineLog } from "$lib/types";
import { AlarmLifecycle } from "$lib/types";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { statusBadge } from "$lib/ui";

export const INFUSION_PUMP_LOCAL_SESSION_ID = "local:infusion-pump";
export const INFUSION_PUMP_DEFAULT_MODEL = INFUSION_PUMP_MODELS[0];

export const INFUSION_MODES = [
  "dropRate",
  "volume",
  "weight",
  "drugLibrary",
  "program",
  "timeVolume",
  "neonatal",
  "micro",
] as const;

export type InfusionMode = (typeof INFUSION_MODES)[number];

export type InfusionParameterId =
  | "dropRate"
  | "flowRate"
  | "presetVolume"
  | "remainingTime"
  | "pressure"
  | "infusionSetBrand"
  | "accumulatedVolume"
  | "heaterSetTemperature"
  | "heaterCurrentTemperature"
  | "drugConcentration"
  | "doseRate"
  | "weight"
  | "drug"
  | "configuredStages"
  | "stageDelay"
  | "currentStage"
  | "totalInfusionTime"
  | "infusedTime";

type InfusionPumpState = {
  telemetry: InfusionPumpTelemetry;
  logs: MachineLog[];
  live: boolean;
  generation: number | null;
  lastSync: string;
  textAssemblies: Partial<Record<InfusionTextChunk["kind"], InfusionTextAssembly>>;
  logStorage: LogStorageInfo | null;
  logStorageStatus: LogStorageStatus;
};

const HISTORY_PAGE_SIZE = 10;
const HISTORY_EXPORT_BATCH_SIZE = 50;
let nextHistoryRequestId = 1;

function allocateHistoryRequestId() {
  return nextHistoryRequestId++;
}

function historyTotalPages(totalRecords: number | null | undefined) {
  return Math.max(1, Math.ceil(Math.max(0, totalRecords ?? 0) / HISTORY_PAGE_SIZE));
}

function historyTargetPage(
  action: "reset" | "next" | "previous" | number,
  currentPage: number,
  totalPages: number | null,
) {
  const requested = typeof action === "number"
    ? action
    : action === "next" ? currentPage + 1 : action === "previous" ? currentPage - 1 : 1;
  return Math.max(1, totalPages === null ? requested : Math.min(requested, totalPages));
}

type ParameterDefinition = {
  id: InfusionParameterId;
  labelKey: I18nKey;
  value: string;
  unit?: string;
};

type ActiveSpecialState = {
  labelKey: I18nKey;
  tone: "info" | "success";
};

export type InfusionSpecialState = "kvo" | "bolus" | "prime";
export type InfusionRunState = "idle" | "running" | "paused" | "fault";

type InfusionSpecialStateMock = Pick<
  InfusionPumpTelemetry,
  "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl" | "remainingTime"
>;

export type InfusionProgramStage = {
  id: number;
  volume: string;
  time: string;
  flowRate: string;
};

export type InfusionPumpTelemetry = {
  runState: InfusionRunState;
  mode: InfusionMode;
  specialState: InfusionSpecialState | null;
  runtimeSeconds: number;
  batteryPercent: number | null;
  faultCode: number;
  chargeState: "notCharging" | "charging" | "complete";
  flowRateMlPerHour: number;
  dropFactorDropsPerMl: number;
  presetVolumeMl: number;
  accumulatedVolumeMl: number;
  remainingTime: string;
  pressureKpa: number | null;
  pressureScaleMaxKpa: number;
  infusionSetBrand: string;
  heaterSetTemperatureC: number | null;
  heaterCurrentTemperatureC: number | null;
  drugConcentrationMgPerMl: number | null;
  doseRateMicrogramsPerKgMinute: number | null;
  weightKg: number | null;
  drug: string;
  stageDelay: string;
  currentStage: number;
  configuredStages: number;
  totalInfusionTime: string;
  infusedTime: string;
  programStages: InfusionProgramStage[];
};

type InfusionVisualizationInput = {
  flowRateMlPerHour: number;
  dropFactorDropsPerMl: number;
  presetVolumeMl: number;
  accumulatedVolumeMl: number;
};

export type InfusionVisualizationMetrics = {
  dropsPerMinute: number;
  dropIntervalSeconds: number;
  completionPercentage: number;
  remainingVolumeMl: number;
};

type InfusionMockProgressInput = {
  flowRateMlPerHour: number;
  presetVolumeMl: number;
  accumulatedVolumeMl: number;
};

const MOCK_INFUSION_TELEMETRY: InfusionPumpTelemetry = {
  runState: "running",
  mode: "volume",
  specialState: null,
  runtimeSeconds: 2_208,
  batteryPercent: 86,
  faultCode: 0,
  chargeState: "notCharging",
  flowRateMlPerHour: 60,
  dropFactorDropsPerMl: 20,
  presetVolumeMl: 500,
  accumulatedVolumeMl: 36.8,
  remainingTime: "07:42:18",
  pressureKpa: 12,
  pressureScaleMaxKpa: 50,
  infusionSetBrand: "通盛易达",
  heaterSetTemperatureC: 37,
  heaterCurrentTemperatureC: 36.8,
  drugConcentrationMgPerMl: 1,
  doseRateMicrogramsPerKgMinute: 2,
  weightKg: 60,
  drug: "多巴胺",
  stageDelay: "00:05:00",
  currentStage: 2,
  configuredStages: 8,
  totalInfusionTime: "08:00:00",
  infusedTime: "00:36:48",
  programStages: [
    { id: 1, volume: "50 mL", time: "00:30:00", flowRate: "100 mL/h" },
    { id: 2, volume: "60 mL", time: "01:00:00", flowRate: "60 mL/h" },
    { id: 3, volume: "70 mL", time: "01:00:00", flowRate: "70 mL/h" },
    { id: 4, volume: "80 mL", time: "01:20:00", flowRate: "60 mL/h" },
    { id: 5, volume: "80 mL", time: "01:36:00", flowRate: "50 mL/h" },
    { id: 6, volume: "70 mL", time: "01:45:00", flowRate: "40 mL/h" },
    { id: 7, volume: "50 mL", time: "01:40:00", flowRate: "30 mL/h" },
    { id: 8, volume: "40 mL", time: "02:00:00", flowRate: "20 mL/h" },
  ],
};

export const INFUSION_SPECIAL_STATE_MOCKS: Record<
  InfusionSpecialState,
  InfusionSpecialStateMock
> = {
  kvo: {
    flowRateMlPerHour: 5,
    presetVolumeMl: 10,
    accumulatedVolumeMl: 2.5,
    remainingTime: "",
  },
  bolus: {
    flowRateMlPerHour: 300,
    presetVolumeMl: 20,
    accumulatedVolumeMl: 5,
    remainingTime: "",
  },
  prime: {
    flowRateMlPerHour: 600,
    presetVolumeMl: 30,
    accumulatedVolumeMl: 0,
    remainingTime: "",
  },
};

export function calculateInfusionVisualization(
  input: InfusionVisualizationInput,
): InfusionVisualizationMetrics {
  const safeFlowRate = Math.max(0, input.flowRateMlPerHour);
  const safeDropFactor = Math.max(0, input.dropFactorDropsPerMl);
  const safePresetVolume = Math.max(0, input.presetVolumeMl);
  const safeAccumulatedVolume = Math.min(
    safePresetVolume,
    Math.max(0, input.accumulatedVolumeMl),
  );
  const dropsPerMinute = (safeFlowRate * safeDropFactor) / 60;

  return {
    dropsPerMinute,
    dropIntervalSeconds: dropsPerMinute > 0 ? 60 / dropsPerMinute : 0,
    completionPercentage: safePresetVolume > 0
      ? (safeAccumulatedVolume / safePresetVolume) * 100
      : 0,
    remainingVolumeMl: safePresetVolume - safeAccumulatedVolume,
  };
}

export function calculateMockAccumulatedVolume(
  input: InfusionMockProgressInput,
  elapsedSeconds: number,
): number {
  const safePresetVolume = Math.max(0, input.presetVolumeMl);
  const safeAccumulatedVolume = Math.min(
    safePresetVolume,
    Math.max(0, input.accumulatedVolumeMl),
  );
  const deliveredVolume = Math.max(0, input.flowRateMlPerHour) * Math.max(0, elapsedSeconds) / 3_600;
  return Math.min(safePresetVolume, safeAccumulatedVolume + deliveredVolume);
}

const BASE_PARAMETER_IDS: InfusionParameterId[] = [
  "dropRate",
  "flowRate",
  "presetVolume",
  "remainingTime",
  "pressure",
  "infusionSetBrand",
  "accumulatedVolume",
  "heaterSetTemperature",
  "heaterCurrentTemperature",
];

const MODE_PARAMETER_IDS: Partial<Record<InfusionMode, InfusionParameterId[]>> = {
  weight: ["drugConcentration", "doseRate", "weight"],
  drugLibrary: ["drugConcentration", "doseRate", "drug", "weight"],
  program: ["stageDelay"],
  timeVolume: ["totalInfusionTime", "infusedTime"],
};

const HIDE_DROP_RATE = new Set<InfusionMode>(["weight", "drugLibrary", "program"]);

const INFUSION_ANIMATION_PARAMETER_IDS = new Set<InfusionParameterId>([
  "dropRate",
  "flowRate",
  "presetVolume",
  "accumulatedVolume",
  "remainingTime",
  "infusionSetBrand",
]);

const MERGED_TEMPERATURE_PARAMETER_IDS = new Set<InfusionParameterId>([
  "heaterSetTemperature",
  "heaterCurrentTemperature",
]);

export function parseInfusionDuration(value: string): number | null {
  const parts = value.split(":").map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part) || part < 0)) {
    return null;
  }
  const [hours, minutes, seconds] = parts;
  if (minutes >= 60 || seconds >= 60) return null;
  return hours * 3_600 + minutes * 60 + seconds;
}

export function formatInfusionCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3_600);
  const minutes = Math.floor((clamped % 3_600) / 60);
  const seconds = clamped % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

export function calculateInfusionRemainingSeconds({
  flowRateMlPerHour,
  presetVolumeMl,
  accumulatedVolumeMl,
}: Pick<
  InfusionPumpTelemetry,
  "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl"
>): number | null {
  const remainingVolumeMl = Math.max(0, presetVolumeMl - accumulatedVolumeMl);
  if (remainingVolumeMl === 0) return 0;
  if (flowRateMlPerHour <= 0) return null;
  return Math.ceil((remainingVolumeMl / flowRateMlPerHour) * 3_600);
}

export function resolveInfusionRemainingTime(
  telemetry: Pick<
    InfusionPumpTelemetry,
    "remainingTime" | "flowRateMlPerHour" | "presetVolumeMl" | "accumulatedVolumeMl"
  >,
): string {
  if (parseInfusionDuration(telemetry.remainingTime) !== null) {
    return telemetry.remainingTime;
  }
  const calculatedSeconds = calculateInfusionRemainingSeconds(telemetry);
  return calculatedSeconds === null ? "--:--:--" : formatInfusionCountdown(calculatedSeconds);
}

export function calculateProgramPresetVolume(stages: InfusionProgramStage[]): number {
  return stages.reduce((total, stage) => {
    const volume = Number.parseFloat(stage.volume);
    return total + (Number.isFinite(volume) ? Math.max(0, volume) : 0);
  }, 0);
}

function useInfusionCountdown(value: string, running: boolean): string {
  const [remainingSeconds, setRemainingSeconds] = useState(() => parseInfusionDuration(value));

  useEffect(() => {
    setRemainingSeconds(parseInfusionDuration(value));
  }, [value]);

  useEffect(() => {
    if (!running) return undefined;
    const intervalId = window.setInterval(() => {
      setRemainingSeconds((current) => current === null ? null : Math.max(0, current - 1));
    }, 1_000);
    return () => window.clearInterval(intervalId);
  }, [running]);

  return remainingSeconds === null ? value : formatInfusionCountdown(remainingSeconds);
}

export function infusionVisibleParameterIds(mode: InfusionMode): InfusionParameterId[] {
  return [
    ...BASE_PARAMETER_IDS.filter((id) => {
      if (id === "dropRate" && HIDE_DROP_RATE.has(mode)) return false;
      return true;
    }),
    ...(MODE_PARAMETER_IDS[mode] ?? []),
  ];
}

const modeLabelKeys: Record<InfusionMode, I18nKey> = {
  dropRate: "infusion.mode.dropRate",
  volume: "infusion.mode.volume",
  weight: "infusion.mode.weight",
  drugLibrary: "infusion.mode.drugLibrary",
  program: "infusion.mode.program",
  timeVolume: "infusion.mode.timeVolume",
  neonatal: "infusion.mode.neonatal",
  micro: "infusion.mode.micro",
};

const specialStateDefinitions: Record<InfusionSpecialState, ActiveSpecialState> = {
  kvo: {
    labelKey: "infusion.special.kvo",
    tone: "info",
  },
  bolus: {
    labelKey: "infusion.special.bolus",
    tone: "info",
  },
  prime: {
    labelKey: "infusion.special.prime",
    tone: "success",
  },
};

const runStateLabelKeys: Record<InfusionRunState, I18nKey> = {
  running: "infusion.status.running",
  idle: "infusion.status.idle",
  paused: "infusion.status.paused",
  fault: "infusion.status.fault",
};

const runStateBadgeTones: Record<InfusionRunState, Parameters<typeof statusBadge>[0]> = {
  running: "ok",
  idle: "muted",
  paused: "warn",
  fault: "danger",
};

function parameterDefinitions(
  telemetry: InfusionPumpTelemetry,
  visualization: InfusionVisualizationMetrics,
): Record<InfusionParameterId, ParameterDefinition> {
  return {
    dropRate: { id: "dropRate", labelKey: "infusion.parameter.dropRate", value: visualization.dropsPerMinute.toFixed(0), unit: "滴/分" },
    flowRate: { id: "flowRate", labelKey: "infusion.parameter.flowRate", value: telemetry.flowRateMlPerHour.toFixed(1), unit: "mL/h" },
    presetVolume: { id: "presetVolume", labelKey: "infusion.parameter.presetVolume", value: telemetry.presetVolumeMl.toFixed(0), unit: "mL" },
    remainingTime: { id: "remainingTime", labelKey: "infusion.parameter.remainingTime", value: resolveInfusionRemainingTime(telemetry) },
    pressure: { id: "pressure", labelKey: "infusion.parameter.pressure", value: fixedOrUnknown(telemetry.pressureKpa, 0), unit: "kPa" },
    infusionSetBrand: { id: "infusionSetBrand", labelKey: "infusion.parameter.infusionSetBrand", value: `${telemetry.infusionSetBrand} ${telemetry.dropFactorDropsPerMl}`, unit: "滴/mL" },
    accumulatedVolume: { id: "accumulatedVolume", labelKey: "infusion.parameter.accumulatedVolume", value: telemetry.accumulatedVolumeMl.toFixed(1), unit: "mL" },
    heaterSetTemperature: { id: "heaterSetTemperature", labelKey: "infusion.parameter.heaterSetTemperature", value: fixedOrUnknown(telemetry.heaterSetTemperatureC, 1), unit: "℃" },
    heaterCurrentTemperature: { id: "heaterCurrentTemperature", labelKey: "infusion.parameter.heaterCurrentTemperature", value: fixedOrUnknown(telemetry.heaterCurrentTemperatureC, 1), unit: "℃" },
    drugConcentration: { id: "drugConcentration", labelKey: "infusion.parameter.drugConcentration", value: fixedOrUnknown(telemetry.drugConcentrationMgPerMl, 1), unit: "mg/mL" },
    doseRate: { id: "doseRate", labelKey: "infusion.parameter.doseRate", value: fixedOrUnknown(telemetry.doseRateMicrogramsPerKgMinute, 1), unit: "μg/kg/min" },
    weight: { id: "weight", labelKey: "infusion.parameter.weight", value: fixedOrUnknown(telemetry.weightKg, 0), unit: "kg" },
    drug: { id: "drug", labelKey: "infusion.parameter.drug", value: telemetry.drug },
    configuredStages: { id: "configuredStages", labelKey: "infusion.parameter.configuredStages", value: String(telemetry.configuredStages), unit: "阶段" },
    stageDelay: { id: "stageDelay", labelKey: "infusion.parameter.stageDelay", value: telemetry.stageDelay },
    currentStage: { id: "currentStage", labelKey: "infusion.parameter.currentStage", value: `${telemetry.currentStage} / ${telemetry.configuredStages}` },
    totalInfusionTime: { id: "totalInfusionTime", labelKey: "infusion.parameter.totalInfusionTime", value: telemetry.totalInfusionTime },
    infusedTime: { id: "infusedTime", labelKey: "infusion.parameter.infusedTime", value: telemetry.infusedTime },
  };
}

function localizedParameter(
  definition: ParameterDefinition,
  locale: Locale,
): ParameterDefinition {
  if (locale === "zh-CN") return definition;
  if (definition.id === "dropRate") return { ...definition, unit: "drops/min" };
  if (definition.id === "infusionSetBrand") return { ...definition, unit: "drops/mL" };
  if (definition.id === "configuredStages") return { ...definition, unit: "stages" };
  return definition;
}

function fixedOrUnknown(value: number | null, digits: number): string {
  return value === null ? "--" : value.toFixed(digits);
}

function initialLogs(locale: Locale): MachineLog[] {
  const zh = locale === "zh-CN";
  const rows: Array<[MachineLog["level"], string, string, string]> = [
    ["INFO", zh ? "系统" : "System", zh ? "设备启动" : "Device started", zh ? "输液泵完成启动并进入待机。" : "The infusion pump started and entered standby."],
    ["INFO", zh ? "输液" : "Infusion", zh ? "参数确认" : "Parameters confirmed", zh ? "容量模式参数已确认。" : "Volume mode parameters were confirmed."],
    ["INFO", zh ? "加温" : "Heating", zh ? "加温启动" : "Heating started", zh ? "加温目标温度设置为 37.0 ℃。" : "The warming target was set to 37.0 °C."],
    ["INFO", zh ? "输液" : "Infusion", zh ? "输液开始" : "Infusion started", zh ? "输液已按 60.0 mL/h 启动。" : "Infusion started at 60.0 mL/h."],
    ["WARN", zh ? "压力" : "Pressure", zh ? "压力波动" : "Pressure fluctuation", zh ? "管路压力短时升高，请检查管路状态。" : "Line pressure rose briefly. Check the infusion line."],
    ["INFO", zh ? "压力" : "Pressure", zh ? "压力恢复" : "Pressure recovered", zh ? "管路压力已恢复至正常范围。" : "Line pressure returned to the normal range."],
    ["INFO", zh ? "输液" : "Infusion", zh ? "累计量更新" : "Infused volume updated", zh ? "累计输注量达到 20.0 mL。" : "The infused volume reached 20.0 mL."],
    ["INFO", zh ? "加温" : "Heating", zh ? "温度稳定" : "Temperature stable", zh ? "当前液体温度稳定在 36.8 ℃。" : "The current fluid temperature is stable at 36.8 °C."],
    ["WARN", zh ? "输液器" : "Infusion Set", zh ? "滴速偏差" : "Drop rate deviation", zh ? "检测到短时滴速偏差，请确认输液器安装。" : "A short drop-rate deviation was detected. Check the infusion set."],
    ["INFO", zh ? "输液器" : "Infusion Set", zh ? "滴速恢复" : "Drop rate recovered", zh ? "滴速已恢复至设定范围。" : "The drop rate returned to its configured range."],
    ["INFO", zh ? "输液" : "Infusion", zh ? "累计量更新" : "Infused volume updated", zh ? "累计输注量达到 36.8 mL。" : "The infused volume reached 36.8 mL."],
    ["INFO", zh ? "系统" : "System", zh ? "状态同步" : "Status synchronized", zh ? "当前设备状态已同步。" : "The current device state was synchronized."],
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

function initialState(): InfusionPumpState {
  return {
    telemetry: MOCK_INFUSION_TELEMETRY,
    logs: initialLogs("zh-CN"),
    live: false,
    generation: null,
    lastSync: "--",
    textAssemblies: {},
    logStorage: null,
    logStorageStatus: "loading",
  };
}

function emptyLiveTelemetry(): InfusionPumpTelemetry {
  return {
    ...MOCK_INFUSION_TELEMETRY,
    runState: "idle",
    mode: "volume",
    specialState: null,
    runtimeSeconds: 0,
    batteryPercent: null,
    faultCode: 0,
    chargeState: "notCharging",
    flowRateMlPerHour: 0,
    dropFactorDropsPerMl: 0,
    presetVolumeMl: 0,
    accumulatedVolumeMl: 0,
    remainingTime: "",
    pressureKpa: null,
    pressureScaleMaxKpa: 0,
    infusionSetBrand: "",
    heaterSetTemperatureC: null,
    heaterCurrentTemperatureC: null,
    drugConcentrationMgPerMl: null,
    doseRateMicrogramsPerKgMinute: null,
    weightKg: null,
    drug: "",
    stageDelay: "",
    currentStage: 0,
    configuredStages: 0,
    totalInfusionTime: "",
    infusedTime: "",
    programStages: [],
  };
}

function isInfusionPumpState(value: unknown): value is InfusionPumpState {
  return Boolean(
    value
      && typeof value === "object"
      && "telemetry" in value
      && Array.isArray((value as InfusionPumpState).logs),
  );
}

function summary(state: InfusionPumpState): DeviceSummary {
  return {
    runState: state.telemetry.runState,
    batteryPercent: state.telemetry.batteryPercent,
    alarmCount: state.telemetry.faultCode !== 0 || state.telemetry.runState === "fault" ? 1 : 0,
    lastSync: state.lastSync,
  };
}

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
    summary: `当前设备报警：${event}`,
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: 0x0200 + faultCode, arg0: 0, arg1: 0 },
  };
}

export function reduceInfusionPumpState(
  value: unknown,
  event: DeviceEvent,
): DeviceModuleUpdate {
  const current = isInfusionPumpState(value) ? value : initialState();
  if (event.type === "log-storage") {
    const next: InfusionPumpState = {
      ...current,
      logStorage: event.payload.info ?? current.logStorage,
      logStorageStatus: event.payload.status,
      lastSync: event.payload.status === "ready"
        ? event.receivedAt.toLocaleTimeString("zh-CN", { hour12: false })
        : current.lastSync,
    };
    return { state: next, summary: summary(next) };
  }
  if (event.type === "history") {
    return { state: current, summary: summary(current) };
  }
  if (event.type === "status") {
    const telemetry = current.live
      ? { ...current.telemetry, programStages: [...current.telemetry.programStages] }
      : emptyLiveTelemetry();
    telemetry.runState = event.payload.state;
    telemetry.runtimeSeconds = event.payload.runtimeSeconds;
    telemetry.batteryPercent = event.payload.batteryPercent;
    telemetry.faultCode = event.payload.faultCode;
    telemetry.chargeState = event.payload.chargeState;
    const next: InfusionPumpState = {
      ...current,
      telemetry,
      logs: current.live ? current.logs : current.logs.filter((log) => !log.id.startsWith("infusion-local-")),
      live: true,
      lastSync: event.receivedAt.toLocaleTimeString("zh-CN", { hour12: false }),
    };
    return { state: next, summary: summary(next) };
  }
  if (event.type === "log") {
    const log = event.payload;
    const next: InfusionPumpState = {
      ...current,
      logs: [{
        id: `infusion-log-${event.receivedAt.getTime()}-${log.code}-${log.arg0}-${log.arg1}`,
        date: event.receivedAt.toLocaleDateString("zh-CN"),
        time: event.receivedAt.toLocaleTimeString("zh-CN", { hour12: false }),
        level: log.level,
        module: log.module,
        event: log.eventName,
        summary: log.summary,
        integrity: "需复核" as const,
        source: "realtime" as const,
        alarmLifecycle: log.alarmLifecycle,
        deviceEvent: { code: log.code, arg0: log.arg0, arg1: log.arg1 },
      }, ...current.logs].slice(0, 200),
      lastSync: event.receivedAt.toLocaleTimeString("zh-CN", { hour12: false }),
    };
    return { state: next, summary: summary(next) };
  }
  if (event.type !== "infusion") return { state: current, summary: summary(current) };

  const patch = event.payload;
  const generationChanged = patch.generation !== undefined
    && current.generation !== null
    && patch.generation !== current.generation;
  const telemetry = current.live
    ? generationChanged
      ? resetGenerationTelemetry(current.telemetry)
      : { ...current.telemetry, programStages: [...current.telemetry.programStages] }
    : emptyLiveTelemetry();
  const textAssemblies: InfusionPumpState["textAssemblies"] = current.live && !generationChanged
    ? Object.fromEntries(Object.entries(current.textAssemblies).map(([key, value]) => [
        key,
        value ? { total: value.total, bytes: [...value.bytes], received: [...value.received] } : value,
      ]))
    : {};

  if (patch.runState !== undefined) telemetry.runState = patch.runState;
  if (patch.mode !== undefined) telemetry.mode = patch.mode;
  if (patch.specialState !== undefined) telemetry.specialState = patch.specialState;
  if (patch.runtimeSeconds !== undefined) telemetry.runtimeSeconds = patch.runtimeSeconds;
  if (patch.batteryPercent !== undefined) telemetry.batteryPercent = patch.batteryPercent;
  if (patch.faultCode !== undefined) telemetry.faultCode = patch.faultCode;
  if (patch.chargeState !== undefined) telemetry.chargeState = patch.chargeState;
  if (patch.flowRateMlPerHour !== undefined) telemetry.flowRateMlPerHour = patch.flowRateMlPerHour;
  if (patch.dropFactorDropsPerMl !== undefined) telemetry.dropFactorDropsPerMl = patch.dropFactorDropsPerMl;
  if (patch.presetVolumeMl !== undefined) telemetry.presetVolumeMl = patch.presetVolumeMl;
  if (patch.accumulatedVolumeMl !== undefined) telemetry.accumulatedVolumeMl = patch.accumulatedVolumeMl;
  if (patch.remainingTimeSeconds !== undefined) telemetry.remainingTime = patch.remainingTimeSeconds === null ? "" : formatInfusionCountdown(patch.remainingTimeSeconds);
  if (patch.pressureKpa !== undefined) telemetry.pressureKpa = patch.pressureKpa;
  if (patch.pressureScaleMaxKpa !== undefined) telemetry.pressureScaleMaxKpa = patch.pressureScaleMaxKpa;
  if (patch.heaterSetTemperatureC !== undefined) telemetry.heaterSetTemperatureC = patch.heaterSetTemperatureC;
  if (patch.heaterCurrentTemperatureC !== undefined) telemetry.heaterCurrentTemperatureC = patch.heaterCurrentTemperatureC;
  if (patch.drugConcentrationMgPerMl !== undefined) telemetry.drugConcentrationMgPerMl = patch.drugConcentrationMgPerMl;
  if (patch.doseRateMicrogramsPerKgMinute !== undefined) telemetry.doseRateMicrogramsPerKgMinute = patch.doseRateMicrogramsPerKgMinute;
  if (patch.weightKg !== undefined) telemetry.weightKg = patch.weightKg;
  if (patch.stageDelaySeconds !== undefined) telemetry.stageDelay = patch.stageDelaySeconds === null ? "" : formatInfusionCountdown(patch.stageDelaySeconds);
  if (patch.currentStage !== undefined) telemetry.currentStage = patch.currentStage + 1;
  if (patch.configuredStages !== undefined) telemetry.configuredStages = patch.configuredStages;
  if (patch.totalInfusionTimeSeconds !== undefined) telemetry.totalInfusionTime = patch.totalInfusionTimeSeconds === null ? "" : formatInfusionCountdown(patch.totalInfusionTimeSeconds);
  if (patch.infusedTimeSeconds !== undefined) telemetry.infusedTime = patch.infusedTimeSeconds === null ? "" : formatInfusionCountdown(patch.infusedTimeSeconds);
  if (patch.textChunk) {
    const key = patch.textChunk.kind;
    const appended = appendInfusionTextChunk(textAssemblies[key], patch.textChunk);
    textAssemblies[key] = appended.assembly;
    if (appended.complete) telemetry[key] = appended.text;
  }
  if (patch.programStage) {
    const stage = patch.programStage;
    const next = telemetry.programStages.filter((item) => item.id !== stage.index + 1);
    if (stage.configured) {
      next.push({
        id: stage.index + 1,
        volume: `${stage.volumeMl} mL`,
        time: formatInfusionCountdown(stage.durationSeconds),
        flowRate: `${stage.flowRateMlPerHour} mL/h`,
      });
    }
    telemetry.programStages = next.sort((left, right) => left.id - right.id);
  }
  const state: InfusionPumpState = {
    ...current,
    telemetry,
    logs: current.live ? current.logs : current.logs.filter((log) => !log.id.startsWith("infusion-local-")),
    live: true,
    generation: patch.generation ?? current.generation,
    lastSync: event.receivedAt.toLocaleTimeString("zh-CN", { hour12: false }),
    textAssemblies,
  };
  return { state, summary: summary(state) };
}

function resetGenerationTelemetry(current: InfusionPumpTelemetry): InfusionPumpTelemetry {
  return {
    ...current,
    infusionSetBrand: "",
    drugConcentrationMgPerMl: null,
    doseRateMicrogramsPerKgMinute: null,
    weightKg: null,
    drug: "",
    stageDelay: "",
    currentStage: 0,
    configuredStages: 0,
    totalInfusionTime: "",
    infusedTime: "",
    programStages: [],
  };
}

function InlineParameter({ definition }: { definition: ParameterDefinition }) {
  const { t } = useI18n();
  return (
    <div className="infusion-detail-item">
      <span>{t(definition.labelKey)}</span>
      <strong>
        {definition.value}
        {definition.unit && (
          <em>{definition.unit}</em>
        )}
      </strong>
    </div>
  );
}

function TemperatureReadout({
  telemetry,
  showData,
}: {
  telemetry: InfusionPumpTelemetry;
  showData: boolean;
}) {
  const { t } = useI18n();
  const readings = [
    ["infusion.temperature.set", telemetry.heaterSetTemperatureC],
    ["infusion.temperature.current", telemetry.heaterCurrentTemperatureC],
  ] as const;

  return (
    <div
      className="infusion-temperature-readout"
      aria-label={t("infusion.parameter.heaterTemperature")}
    >
      <svg className="infusion-temperature-icon" viewBox="0 0 32 48" aria-hidden="true">
        <path d="M11 7 A5 5 0 0 1 21 7 V28 A10 10 0 1 1 11 28 Z" />
        <path className="infusion-temperature-column" d="M16 13 V33" />
        <circle className="infusion-temperature-bulb" cx="16" cy="35" r="5" />
      </svg>
      <div className="infusion-temperature-readings">
        {readings.map(([labelKey, value]) => (
          <div key={labelKey}>
            <span>{t(labelKey)}</span>
            <strong>{showData && value !== null ? <>{value.toFixed(1)} <em>℃</em></> : "--"}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

function InfusionAnimation({
  metrics,
  telemetry,
  showDropRate,
  showRemainingTime,
  showPressure,
  showTemperature,
  supportingParameters,
  mode,
}: {
  metrics: InfusionVisualizationMetrics;
  telemetry: InfusionPumpTelemetry;
  showDropRate: boolean;
  showRemainingTime: boolean;
  showPressure: boolean;
  showTemperature: boolean;
  supportingParameters: ParameterDefinition[];
  mode: InfusionMode;
}) {
  const { locale, t } = useI18n();
  const isStandby = telemetry.runState === "idle";
  const resolvedRemainingTime = resolveInfusionRemainingTime(telemetry);
  const remainingTime = useInfusionCountdown(
    resolvedRemainingTime,
    telemetry.runState === "running",
  );
  const remainingPercentage = 100 - metrics.completionPercentage;
  const bottleLiquidHeight = 95 * (remainingPercentage / 100);
  const bottleLiquidTop = 126 - bottleLiquidHeight;
  const bottleDrug = mode === "drugLibrary"
    ? supportingParameters.find((definition) => definition.id === "drug")
    : undefined;
  const programStageDelay = mode === "program"
    ? supportingParameters.find((definition) => definition.id === "stageDelay")
    : undefined;
  const detailParameters = supportingParameters.filter(
    (definition) => definition !== bottleDrug && definition !== programStageDelay,
  );
  const animationStyle = {
    "--infusion-drop-period": `${metrics.dropIntervalSeconds}s`,
    "--infusion-progress": `${metrics.completionPercentage}%`,
  } as CSSProperties;

  return (
    <div
      className={`infusion-animation is-${telemetry.runState}`}
      style={animationStyle}
    >
      <div className="infusion-live-stage">
        {!isStandby && showRemainingTime && (
          <div className="infusion-countdown" role="timer" aria-live="off">
            <span>{t("infusion.parameter.remainingTime")}</span>
            <strong>{remainingTime}</strong>
          </div>
        )}

        <div className="infusion-set-brand">
          <span>{t("infusion.parameter.infusionSetBrand")}</span>
          <strong>
            {isStandby
              ? "--"
              : <>{telemetry.infusionSetBrand} · {telemetry.dropFactorDropsPerMl} {locale === "zh-CN" ? "滴/mL" : "drops/mL"}</>}
          </strong>
        </div>

        <div className="infusion-live-side is-left">
          {!isStandby && <div className="infusion-live-readout is-flow-rate">
            <span>{t("infusion.parameter.flowRate")}</span>
            <strong>
              {telemetry.flowRateMlPerHour.toFixed(1)}
              <em>mL/h</em>
            </strong>
          </div>}
          {showPressure && (
            <PressureIndicator
              value={telemetry.pressureKpa}
              max={telemetry.pressureScaleMaxKpa}
              showData={!isStandby}
            />
          )}
        </div>

        <div
          className="infusion-bottle-stage"
          role="img"
          aria-label={isStandby
            ? t("infusion.status.idle")
            : t("infusion.animationLabel", {
                flowRate: telemetry.flowRateMlPerHour.toFixed(1),
                dropRate: metrics.dropsPerMinute.toFixed(0),
                accumulated: telemetry.accumulatedVolumeMl.toFixed(2),
                preset: telemetry.presetVolumeMl.toFixed(0),
              })}
        >
          <svg className="infusion-bottle-visual" viewBox="0 0 320 170" aria-hidden="true">
            <defs>
              <clipPath id="infusion-bottle-liquid-clip">
                <path d="M108 29 Q108 20 117 20 H163 Q172 20 172 29 L176 94 Q177 108 165 116 L156 122 L153 133 H127 L124 122 L115 116 Q103 108 104 94 Z" />
              </clipPath>
            </defs>
            <g className="infusion-bottle-assembly" transform="translate(-45 0)">
              <path className="infusion-hanger" d="M140 3 V12 M122 12 Q140 2 158 12 H122" />
              <path className="infusion-bottle-body" d="M108 29 Q108 20 117 20 H163 Q172 20 172 29 L176 94 Q177 108 165 116 L156 122 L153 133 H127 L124 122 L115 116 Q103 108 104 94 Z" />
              {!isStandby && (
                <rect
                  className="infusion-bottle-liquid"
                  x="104"
                  y={bottleLiquidTop}
                  width="72"
                  height={bottleLiquidHeight}
                  clipPath="url(#infusion-bottle-liquid-clip)"
                />
              )}
              <path className="infusion-bottle-highlight" d="M117 31 Q111 64 116 100" />
              <path className="infusion-bottle-scale" d="M160 43 H168 M162 54 H168 M160 65 H168 M162 76 H168 M160 87 H168" />
              <rect className="infusion-bottle-label" x="119" y="48" width="42" height="31" rx="5" />
              <path className="infusion-bottle-label-line" d="M127 58 H153 M127 65 H153 M127 72 H145" />
              <rect className="infusion-bottle-neck" x="126" y="132" width="28" height="12" rx="3" />
              <path className="infusion-bottle-cap-ribs" d="M131 135 V141 M136 135 V141 M141 135 V141 M146 135 V141 M151 135 V141" />
            </g>
            <path className="infusion-bottle-connector-backdrop" d="M95 144 C126 164 151 142 142 116 S151 65 176 67 S197 44 220 36" />
            <path className="infusion-bottle-connector" d="M95 144 C126 164 151 142 142 116 S151 65 176 67 S197 44 220 36" />
            <rect className="infusion-drip-chamber-cap" x="212" y="35" width="16" height="8" rx="3" />
            <rect className="infusion-drip-chamber" x="206" y="42" width="28" height="82" rx="13" />
            {!isStandby && <path className="infusion-drip-chamber-liquid" d="M208 95 H232 V109 Q232 122 220 122 Q208 122 208 109 Z" />}
            <path className="infusion-drip-chamber-scale" d="M226 61 H231 M228 71 H231 M226 81 H231" />
            {!isStandby && <circle className="infusion-chamber-drop" cx="220" cy="57" r="4" />}
            <rect className="infusion-drip-chamber-port" x="214" y="123" width="12" height="8" rx="3" />
            <path className="infusion-bottle-tube-backdrop" d="M220 131 C220 148 247 145 257 130 S282 114 310 128" />
            <path className="infusion-bottle-tube" d="M220 131 C220 148 247 145 257 130 S282 114 310 128" />
          </svg>
        </div>

        {!isStandby && bottleDrug && (
          <strong
            className="infusion-bottle-drug"
            aria-label={t(bottleDrug.labelKey)}
          >
            {bottleDrug.value}
          </strong>
        )}

        <div className="infusion-live-side is-right">
          {!isStandby && showDropRate && (
            <div className="infusion-live-readout is-drop-rate">
              <span>{t("infusion.parameter.dropRate")}</span>
              <strong>
                {metrics.dropsPerMinute.toFixed(0)}
                <em>滴/分</em>
              </strong>
            </div>
          )}
          {showTemperature && <TemperatureReadout telemetry={telemetry} showData={!isStandby} />}
        </div>
      </div>

      {!isStandby && <div className="infusion-volume-progress">
        <div className="infusion-volume-readouts">
          <div>
            <span>{t("infusion.parameter.accumulatedVolume")}</span>
            <strong>{telemetry.accumulatedVolumeMl.toFixed(2)} <em>mL</em></strong>
          </div>
          <div>
            <span>{t("infusion.parameter.presetVolume")}</span>
            <strong>{telemetry.presetVolumeMl.toFixed(0)} <em>mL</em></strong>
          </div>
        </div>
        <span className="infusion-volume-track" aria-hidden="true"><span /></span>
        <div className="flex justify-between gap-3 text-[0.68rem] font-bold text-base-content/50">
          <span>{metrics.completionPercentage.toFixed(2)}%</span>
          <span>{t("infusion.remainingVolume", { value: metrics.remainingVolumeMl.toFixed(2) })}</span>
        </div>
      </div>}

      {!isStandby && detailParameters.length > 0 && (
        <div className="infusion-detail-grid">
          {detailParameters.map((definition) => (
            <InlineParameter key={definition.id} definition={definition} />
          ))}
        </div>
      )}

      {!isStandby && mode === "program" && <ProgramStageTimeline telemetry={telemetry} />}
    </div>
  );
}

export function PressureIndicator({
  value,
  max,
  showData,
}: {
  value: number | null;
  max: number;
  showData: boolean;
}) {
  const { t } = useI18n();
  const percentage = value === null || max <= 0
    ? 0
    : Math.min(100, Math.max(0, (value / max) * 100));
  const pressureLevel = percentage < 33 ? "low" : percentage < 67 ? "medium" : "high";

  return (
    <div className="infusion-detail-item infusion-pressure-readout">
      <span>{t("infusion.parameter.pressure")}</span>
      {showData && value !== null && max > 0 ? (
        <div
          className="pressure-display"
          role="img"
          aria-label={t("infusion.pressureLabel", { value, max })}
        >
          <div className="pressure-level-scale" aria-hidden="true">
            <div className="pressure-level-band">
              <span className="is-low" />
              <span className="is-medium" />
              <span className="is-high" />
              <i style={{ "--pressure-position": `${percentage}%` } as CSSProperties} />
            </div>
            <div className="pressure-level-labels">
              <span className={pressureLevel === "low" ? "is-active" : undefined}>{t("infusion.pressure.low")}</span>
              <span className={pressureLevel === "medium" ? "is-active" : undefined}>{t("infusion.pressure.medium")}</span>
              <span className={pressureLevel === "high" ? "is-active" : undefined}>{t("infusion.pressure.high")}</span>
            </div>
          </div>
        </div>
      ) : <strong>--</strong>}
    </div>
  );
}

function ProgramStageTimeline({ telemetry }: { telemetry: InfusionPumpTelemetry }) {
  const { t } = useI18n();
  const stages = telemetry.programStages.map((stage) => ({
    ...stage,
    state: stage.id < telemetry.currentStage
      ? "complete"
      : stage.id === telemetry.currentStage ? "current" : "pending",
  }));
  const currentStageIndex = Math.max(
    0,
    stages.findIndex((stage) => stage.id === telemetry.currentStage),
  );
  const progressPercentage = telemetry.configuredStages > 1
    ? ((Math.max(1, telemetry.currentStage) - 1) / (telemetry.configuredStages - 1)) * 100
    : 0;
  const currentStage = stages[currentStageIndex];
  return (
    <section className="infusion-program-timeline" aria-label={t("infusion.program.stageParameters")}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="m-0 text-sm font-extrabold">{t("infusion.program.stageParameters")}</h3>
        <span className="badge badge-primary badge-soft font-bold">
          {t("infusion.program.currentSummary", { current: telemetry.currentStage, total: telemetry.configuredStages })}
        </span>
      </header>
      <div className="program-stage-delay">
        <span>{t("infusion.parameter.stageDelay")}</span>
        <strong>{telemetry.stageDelay}</strong>
      </div>
      <div className="program-timeline-track">
        <span className="program-timeline-rail" aria-hidden="true">
          <span style={{ width: `${progressPercentage}%` }} />
        </span>
        <ol className="program-timeline">
          {stages.map((stage) => (
            <li
              key={stage.id}
              className={`program-stage is-${stage.state}`}
              aria-current={stage.state === "current" ? "step" : undefined}
              aria-label={`${t("infusion.program.stageNumber", { stage: stage.id })} · ${t(`infusion.program.${stage.state}` as I18nKey)}`}
              aria-describedby={stage.state === "current" ? undefined : `program-stage-tooltip-${stage.id}`}
              tabIndex={stage.state === "current" ? undefined : 0}
            >
              <div className="program-stage-marker" aria-hidden="true"><span>{stage.id}</span></div>
              {stage.state !== "current" && (
                <span
                  id={`program-stage-tooltip-${stage.id}`}
                  className="program-stage-tooltip"
                  role="tooltip"
                >
                  <strong>{t("infusion.program.stageNumber", { stage: stage.id })}</strong>
                  <span>{t(`infusion.program.${stage.state}` as I18nKey)}</span>
                  <dl>
                    <div><dt>{t("infusion.parameter.presetVolume")}</dt><dd>{stage.volume}</dd></div>
                    <div><dt>{t("infusion.program.time")}</dt><dd>{stage.time}</dd></div>
                    <div><dt>{t("infusion.parameter.flowRate")}</dt><dd>{stage.flowRate}</dd></div>
                  </dl>
                </span>
              )}
            </li>
          ))}
        </ol>
      </div>
      {currentStage && (
        <div className="program-current-stage-parameters">
          <header>
            <strong>{t("infusion.program.stageNumber", { stage: currentStage.id })}</strong>
            <span>{t("infusion.program.current")}</span>
          </header>
          <dl>
            <div><dt>{t("infusion.parameter.presetVolume")}</dt><dd>{currentStage.volume}</dd></div>
            <div><dt>{t("infusion.program.time")}</dt><dd>{currentStage.time}</dd></div>
            <div><dt>{t("infusion.parameter.flowRate")}</dt><dd>{currentStage.flowRate}</dd></div>
          </dl>
        </div>
      )}
    </section>
  );
}

function InfusionMonitor({
  mode,
  onModeChange,
  telemetry,
  showDebugModeSwitch,
  onSpecialStateChange,
  onRunStateChange,
}: {
  mode: InfusionMode;
  onModeChange: (mode: InfusionMode) => void;
  telemetry: InfusionPumpTelemetry;
  showDebugModeSwitch: boolean;
  onSpecialStateChange: (state: InfusionSpecialState | null) => void;
  onRunStateChange: (state: InfusionRunState) => void;
}) {
  const { locale, t } = useI18n();
  const activeSpecialState = telemetry.specialState
    ? specialStateDefinitions[telemetry.specialState]
    : null;
  const displayTelemetry = useMemo(
    () => mode === "program" && !activeSpecialState
      ? {
          ...telemetry,
          presetVolumeMl: calculateProgramPresetVolume(telemetry.programStages),
        }
      : telemetry,
    [activeSpecialState, mode, telemetry],
  );
  const visualization = useMemo(
    () => calculateInfusionVisualization(displayTelemetry),
    [displayTelemetry],
  );
  const definitions = parameterDefinitions(displayTelemetry, visualization);
  const parameters = infusionVisibleParameterIds(mode).map((id) =>
    localizedParameter(definitions[id], locale),
  );
  const supportingParameters = parameters.filter(
    (definition) => definition.id !== "pressure"
      && !INFUSION_ANIMATION_PARAMETER_IDS.has(definition.id)
      && !MERGED_TEMPERATURE_PARAMETER_IDS.has(definition.id),
  );
  const showTemperature = parameters.some(
    (definition) => MERGED_TEMPERATURE_PARAMETER_IDS.has(definition.id),
  );
  const showDropRate = parameters.some((definition) => definition.id === "dropRate");
  const showRemainingTime = parameters.some((definition) => definition.id === "remainingTime");
  const showPressure = parameters.some((definition) => definition.id === "pressure");
  const currentModeLabelKey = telemetry.runState === "idle"
    ? runStateLabelKeys.idle
    : modeLabelKeys[mode];

  return (
    <section className="liquid-monitor-page relative grid gap-4 sm:gap-5">
      {showDebugModeSwitch && (
        <details className="infusion-mode-debug-control">
          <summary className="btn btn-neutral btn-sm min-h-10 font-bold shadow-lg">
            {t("infusion.modeDebugToggle")}
          </summary>
          <div className="infusion-mode-debug-popover">
            <label className="grid gap-1.5">
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-base-content/55">
                {t("infusion.runStateSelector")}
              </span>
              <select
                className="select select-bordered min-h-11 w-full font-bold"
                value={telemetry.runState}
                onChange={(event) => onRunStateChange(event.target.value as InfusionRunState)}
              >
                <option value="running">{t("infusion.status.running")}</option>
                <option value="paused">{t("infusion.status.paused")}</option>
                <option value="idle">{t("infusion.status.idle")}</option>
              </select>
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-base-content/55">
                {t("infusion.specialStateSelector")}
              </span>
              <select
                className="select select-bordered min-h-11 w-full font-bold"
                value={telemetry.specialState ?? "none"}
                onChange={(event) => onSpecialStateChange(
                  event.target.value === "none" ? null : event.target.value as InfusionSpecialState,
                )}
              >
                <option value="none">{t("infusion.special.none")}</option>
                {(Object.keys(specialStateDefinitions) as InfusionSpecialState[]).map((item) => (
                  <option key={item} value={item}>{t(specialStateDefinitions[item].labelKey)}</option>
                ))}
              </select>
            </label>
            <label className="mt-3 grid gap-1.5">
              <span className="text-xs font-bold uppercase tracking-[0.08em] text-base-content/55">
                {t("infusion.modeSelector")}
              </span>
              <select
                className="select select-bordered min-h-11 w-full font-bold"
                value={mode}
                onChange={(event) => onModeChange(event.target.value as InfusionMode)}
              >
                {INFUSION_MODES.map((item) => (
                  <option key={item} value={item}>{t(modeLabelKeys[item])}</option>
                ))}
              </select>
            </label>
          </div>
        </details>
      )}

      <section className="grid gap-3" aria-label={t(currentModeLabelKey)}>
        <div className="infusion-mode-heading">
          <h2>
            {t(currentModeLabelKey)}
          </h2>
          <span className="infusion-mode-heading-line" aria-hidden="true" />
          {activeSpecialState && (
            <span className={`badge badge-soft font-bold ${
              activeSpecialState.tone === "success" ? "badge-success" : "badge-info"
            }`}>
              {t(activeSpecialState.labelKey)}
            </span>
          )}
          {telemetry.runState !== "idle"
            && !(activeSpecialState && telemetry.runState === "running") && (
            <span className={statusBadge(runStateBadgeTones[telemetry.runState])}>
              {t(runStateLabelKeys[telemetry.runState])}
            </span>
          )}
        </div>
        <div className="infusion-animation-card">
          <InfusionAnimation
            key={telemetry.runState === "idle" ? "idle" : "active"}
            metrics={visualization}
            telemetry={displayTelemetry}
            showDropRate={showDropRate}
            showRemainingTime={showRemainingTime}
            showPressure={showPressure}
            showTemperature={showTemperature}
            supportingParameters={supportingParameters}
            mode={mode}
          />
        </div>
      </section>
    </section>
  );
}

function InfusionPumpView({
  profile,
  connectionState,
  state: rawState,
  onDisconnect,
  disconnecting,
}: DeviceModuleViewProps) {
  const { locale, t } = useI18n();
  const state = isInfusionPumpState(rawState) ? rawState : initialState();
  const isLocalSession = profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID;
  const [activeTab, setActiveTab] = useState<"monitor" | "device" | "logs">("monitor");
  const [logStorageOverride, setLogStorageOverride] = useState<LogStorageInfo | null>(null);
  const [logStorageStatusOverride, setLogStorageStatusOverride] = useState<LogStorageStatus | null>(null);
  const [logStorageError, setLogStorageError] = useState<string | null>(null);
  const logStorageGeneration = useRef(0);
  const [historyLogs, setHistoryLogs] = useState<MachineLog[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyQueryingPage, setHistoryQueryingPage] = useState(1);
  const [historyNextCursor, setHistoryNextCursor] = useState<HistoryCursor | null>(null);
  const [historyTotalPageCount, setHistoryTotalPageCount] = useState<number | null>(1);
  const [historyTotalRecordCount, setHistoryTotalRecordCount] = useState<number | null>(null);
  const [historyCountLoading, setHistoryCountLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  const historyGeneration = useRef(0);
  const storedLogCount = (logStorageOverride ?? state.logStorage)?.totalRecords ?? null;
  const [manualMode, setManualMode] = useState<InfusionMode>(state.telemetry.mode);
  const [manualSpecialState, setManualSpecialState] = useState<InfusionSpecialState | null>(state.telemetry.specialState);
  const [manualRunState, setManualRunState] = useState<InfusionRunState>(state.telemetry.runState);
  const [mockAccumulatedVolume, setMockAccumulatedVolume] = useState(
    state.telemetry.accumulatedVolumeMl,
  );
  const activeMockParameters = manualSpecialState
    ? INFUSION_SPECIAL_STATE_MOCKS[manualSpecialState]
    : state.telemetry;

  const loadHistoryChunk = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    pageSize: number,
  ) => {
    const requestId = allocateHistoryRequestId();
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, 2))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor };
  }, [profile.address, profile.transport]);

  const queryHistory = useCallback(async (
    filters: HistoryFilters,
    action: "reset" | "next" | "previous" | number,
  ) => {
    if (isLocalSession) return;
    const targetPage = historyTargetPage(action, historyPage, historyTotalPageCount);
    if (action === "next" && historyNextCursor) historyCursors.current[targetPage - 1] = historyNextCursor;
    if (action === "reset") historyCursors.current = [null];
    const generation = ++historyGeneration.current;
    setHistoryQueryingPage(targetPage);
    setHistoryLoading(true);
    setHistoryError(null);
    if (action === "reset") {
      setHistoryLogs([]);
      setHistoryNextCursor(null);
      setHistoryPage(1);
      setHistoryCountLoading(false);
      setHistoryTotalRecordCount(historyFiltersActive(filters) ? null : storedLogCount);
      setHistoryTotalPageCount(historyFiltersActive(filters) ? null : historyTotalPages(storedLogCount));
    }
    try {
      let cursor = historyCursors.current[targetPage - 1];
      if (cursor === undefined) {
        let cachedPageIndex = historyCursors.current.length - 1;
        let walkingCursor = historyCursors.current[cachedPageIndex] ?? null;
        while (cachedPageIndex < targetPage - 1) {
          if (cachedPageIndex > 0 && walkingCursor === null) break;
          const skipped = await loadMatchingHistoryPage(
            walkingCursor,
            HISTORY_PAGE_SIZE,
            (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
          );
          if (historyGeneration.current !== generation) return;
          cachedPageIndex += 1;
          walkingCursor = skipped.nextCursor;
          historyCursors.current[cachedPageIndex] = walkingCursor;
        }
        cursor = historyCursors.current[targetPage - 1];
      }
      if (cursor === undefined) throw new Error("History page cursor unavailable");
      const result = await loadMatchingHistoryPage(
        cursor,
        HISTORY_PAGE_SIZE,
        (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
      );
      if (historyGeneration.current !== generation) return;
      historyCursors.current[targetPage] = result.nextCursor;
      setHistoryLogs(result.logs);
      setHistoryNextCursor(result.nextCursor);
      setHistoryPage(targetPage);
      if (action === "reset" && historyFiltersActive(filters)) {
        setHistoryCountLoading(true);
        const matchingRecords = await countMatchingHistoryRecords(
          (chunkCursor) => loadHistoryChunk(filters, chunkCursor, HISTORY_EXPORT_BATCH_SIZE),
        );
        if (historyGeneration.current !== generation) return;
        setHistoryTotalRecordCount(matchingRecords);
        setHistoryTotalPageCount(historyTotalPages(matchingRecords));
      }
    } catch (error) {
      if (historyGeneration.current === generation) {
        void recordUiErrorDiagnosticEvent("logHistory", error);
        setHistoryError(userFacingErrorText(locale, error, "logHistory"));
      }
    } finally {
      if (historyGeneration.current === generation) {
        setHistoryLoading(false);
        setHistoryCountLoading(false);
      }
    }
  }, [historyNextCursor, historyPage, historyTotalPageCount, isLocalSession, loadHistoryChunk, locale, storedLogCount]);

  const loadHistoryExportPage = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    _exportLocale: Locale,
  ) => {
    const requestId = allocateHistoryRequestId();
    historyGeneration.current += 1;
    setHistoryLoading(false);
    setHistoryError(null);
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, deviceFilters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, deviceFilters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, 2))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords };
  }, [profile.address, profile.transport]);

  const refreshLogStorage = useCallback(async () => {
    if (isLocalSession) return;
    const generation = ++logStorageGeneration.current;
    setLogStorageStatusOverride("loading");
    setLogStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      if (logStorageGeneration.current !== generation) return;
      setLogStorageOverride(info);
      setLogStorageStatusOverride("ready");
      return info;
    } catch (error) {
      if (logStorageGeneration.current !== generation) return;
      void recordUiErrorDiagnosticEvent("logStorage", error);
      setLogStorageError(userFacingErrorText(locale, error, "logStorage"));
      setLogStorageStatusOverride("failed");
      return null;
    }
  }, [isLocalSession, locale, profile.address, profile.transport]);

  const refreshLogs = useCallback(async (filters: HistoryFilters) => {
    await queryHistory(filters, "reset");
  }, [queryHistory]);

  useEffect(() => {
    if (activeTab !== "logs" || isLocalSession || connectionState !== "connected") return;
    void refreshLogStorage().then((info) => {
      if (info) {
        setHistoryTotalRecordCount(info.totalRecords);
        setHistoryTotalPageCount(historyTotalPages(info.totalRecords));
      }
    });
  }, [activeTab, connectionState, isLocalSession, refreshLogStorage]);

  function changeManualSpecialState(nextState: InfusionSpecialState | null) {
    setManualSpecialState(nextState);
    setMockAccumulatedVolume(
      nextState
        ? INFUSION_SPECIAL_STATE_MOCKS[nextState].accumulatedVolumeMl
        : state.telemetry.accumulatedVolumeMl,
    );
  }

  function changeManualRunState(nextState: InfusionRunState) {
    if (nextState === "idle" || manualRunState === "idle") {
      setMockAccumulatedVolume(activeMockParameters.accumulatedVolumeMl);
    }
    setManualRunState(nextState);
  }

  useEffect(() => {
    if (!isLocalSession || manualRunState !== "running") return undefined;

    let previousUpdate = performance.now();
    const intervalId = window.setInterval(() => {
      const currentUpdate = performance.now();
      const elapsedSeconds = (currentUpdate - previousUpdate) / 1_000;
      previousUpdate = currentUpdate;
      setMockAccumulatedVolume((current) => calculateMockAccumulatedVolume(
        { ...activeMockParameters, accumulatedVolumeMl: current },
        elapsedSeconds,
      ));
    }, 250);
    return () => window.clearInterval(intervalId);
  }, [
    isLocalSession,
    activeMockParameters.accumulatedVolumeMl,
    activeMockParameters.flowRateMlPerHour,
    activeMockParameters.presetVolumeMl,
    manualRunState,
  ]);

  const mode = isLocalSession ? manualMode : state.telemetry.mode;
  const telemetry = isLocalSession
    ? {
        ...state.telemetry,
        flowRateMlPerHour: activeMockParameters.flowRateMlPerHour,
        presetVolumeMl: activeMockParameters.presetVolumeMl,
        accumulatedVolumeMl: mockAccumulatedVolume,
        remainingTime: activeMockParameters.remainingTime,
        programStages: MOCK_INFUSION_TELEMETRY.programStages,
        currentStage: MOCK_INFUSION_TELEMETRY.currentStage,
        stageDelay: MOCK_INFUSION_TELEMETRY.stageDelay,
        runState: manualRunState,
        specialState: manualSpecialState,
      }
    : state.telemetry;
  const logs = useMemo(
    () => isLocalSession ? initialLogs(locale) : state.logs,
    [isLocalSession, locale, state.logs],
  );
  const modelName = infusionPumpModelName(profile.advertisedName) ?? INFUSION_PUMP_DEFAULT_MODEL;

  return (
    <div className="liquid-device-workspace grid gap-4 sm:gap-5">
      <header className="liquid-workspace-header liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="m-0 truncate text-2xl font-extrabold tracking-[-0.025em] text-primary sm:text-3xl">
                {profile.alias}
              </h1>
              <span className="badge badge-info badge-soft badge-sm font-bold">
                {modelName}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <BatteryIndicator
              percent={telemetry.batteryPercent}
              chargeState={telemetry.chargeState}
            />
            <div role="tablist" className="liquid-tab-switcher grid min-w-[21rem] grid-cols-3 rounded-xl p-1">
              {(["monitor", "device", "logs"] as const).map((tab) => (
                <button
                  key={tab}
                  role="tab"
                  className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${
                    activeTab === tab
                      ? "liquid-tab-button-active text-primary"
                      : "text-base-content/55 hover:text-base-content"
                  }`}
                  aria-selected={activeTab === tab}
                  onClick={() => setActiveTab(tab)}
                >
                  {t(`device.${tab === "monitor" ? "monitorTab" : tab === "device" ? "deviceTab" : "logsTab"}` as I18nKey)}
                </button>
              ))}
            </div>
            <button
              className="btn btn-ghost min-h-10 gap-2 px-3 font-bold text-error hover:bg-error/10"
              type="button"
              disabled={disconnecting}
              onClick={onDisconnect}
            >
              {disconnecting
                ? <span className="loading loading-spinner loading-sm" />
                : <AppIcon name="disconnect" className="size-5" />}
              <span>{t(disconnecting ? "device.disconnecting" : "device.disconnect")}</span>
            </button>
          </div>
        </div>
      </header>

      <div className={activeTab === "monitor" ? "" : "hidden"} aria-hidden={activeTab !== "monitor"}>
        <InfusionMonitor
          mode={mode}
          onModeChange={setManualMode}
          telemetry={telemetry}
          showDebugModeSwitch={isLocalSession}
          onSpecialStateChange={changeManualSpecialState}
          onRunStateChange={changeManualRunState}
        />
      </div>

      {activeTab === "device" && (
        <section className="liquid-detail-panel liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm" aria-label={t("device.deviceTab")}>
          <DeviceVersionInfo
            profile={profile}
            modelName={modelName}
            connectionLabel={profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID ? t("infusion.protocolPending") : undefined}
          />
        </section>
      )}

      <div className={activeTab === "logs" ? "" : "hidden"} aria-hidden={activeTab !== "logs"}>
        <LogsPage
          active={activeTab === "logs" && connectionState === "connected"}
          exportAvailable={connectionState === "connected" && !isLocalSession}
          logs={isLocalSession ? logs : historyLogs}
          showStorage={!isLocalSession}
          showFilters={!isLocalSession}
          exportContext={{
            deviceAlias: profile.alias,
            productNumber: profile.productNumber,
            advertisedName: profile.advertisedName,
            profileId: profile.profileId,
            transport: profile.transport,
            address: profile.address,
            firmware: profile.firmware,
            protocolVersion: profile.protocolVersion,
          }}
          storage={logStorageOverride ?? state.logStorage}
          storageStatus={logStorageStatusOverride ?? state.logStorageStatus}
          storageError={logStorageError}
          onRefreshStorage={() => void refreshLogStorage()}
          onRefreshHistory={isLocalSession ? undefined : refreshLogs}
          remoteHistory={isLocalSession ? undefined : {
            page: historyPage,
            queryingPage: historyQueryingPage,
            totalPages: historyTotalPageCount,
            totalRecords: historyTotalRecordCount,
            counting: historyCountLoading,
            hasPrevious: historyPage > 1,
            hasNext: historyNextCursor !== null,
            loading: historyLoading,
            error: historyError,
            onQuery: queryHistory,
            loadExportPage: loadHistoryExportPage,
          }}
        />
      </div>
    </div>
  );
}

export function createInfusionPumpModuleState(): DeviceModuleUpdate {
  const state = initialState();
  return { state, summary: summary(state) };
}

export const infusionPumpDeviceModule: DeviceModule = {
  id: "tsyd-infusion-pump",
  matches: (profile) => profile.profileId === 2 || infusionPumpModelName(profile.advertisedName) !== null,
  displayName: (_profile, locale) => locale === "zh-CN" ? "输液泵" : "Infusion Pump",
  createInitialState: createInfusionPumpModuleState,
  reduce: reduceInfusionPumpState,
  logs: (state) => isInfusionPumpState(state) ? state.logs : [],
  alarms: (state) => ({
    logs: isInfusionPumpState(state) ? state.logs : [],
    currentAlarm: isInfusionPumpState(state)
      ? createInfusionCurrentAlarm(state.telemetry.faultCode, state.lastSync)
      : null,
  }),
  View: InfusionPumpView,
};
