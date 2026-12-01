import type { DeviceEvent, DeviceModule, DeviceModuleUpdate, DeviceSummary, LogStorageStatus } from "../device-kernel/types";
import { INFUSION_PUMP_MODELS, infusionPumpModelName } from "../device-identification";
import type { I18nKey, Locale } from "../i18n";
import { appendInfusionTextChunk, infusionAlarmLevel, infusionAlarmSummary, infusionAlarmName, type InfusionTextAssembly, type InfusionTextChunk } from "../infusion-protocol";
import { AlarmLifecycle, type LogStorageInfo, type MachineLog } from "../types";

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

export type InfusionPumpState = {
  telemetry: InfusionPumpTelemetry;
  logs: MachineLog[];
  live: boolean;
  generation: number | null;
  lastSync: string;
  textAssemblies: Partial<Record<InfusionTextChunk["kind"], InfusionTextAssembly>>;
  logStorage: LogStorageInfo | null;
  logStorageStatus: LogStorageStatus;
};

export type ParameterDefinition = {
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
  runState: InfusionRunState | null;
  mode: InfusionMode | null;
  specialState: InfusionSpecialState | null;
  runtimeSeconds: number | null;
  batteryPercent: number | null;
  faultCode: number | null;
  chargeState: "notCharging" | "charging" | "complete" | null;
  flowRateMlPerHour: number | null;
  dropFactorDropsPerMl: number | null;
  presetVolumeMl: number | null;
  accumulatedVolumeMl: number | null;
  remainingTime: string;
  pressureKpa: number | null;
  pressureScaleMaxKpa: number | null;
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
  flowRateMlPerHour: number | null;
  dropFactorDropsPerMl: number | null;
  presetVolumeMl: number | null;
  accumulatedVolumeMl: number | null;
};

export type InfusionVisualizationMetrics = {
  dropsPerMinute: number | null;
  dropIntervalSeconds: number | null;
  completionPercentage: number | null;
  remainingVolumeMl: number | null;
};

type InfusionMockProgressInput = {
  flowRateMlPerHour: number;
  presetVolumeMl: number;
  accumulatedVolumeMl: number;
};

export const MOCK_INFUSION_TELEMETRY: InfusionPumpTelemetry = {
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
  const { flowRateMlPerHour, dropFactorDropsPerMl, presetVolumeMl, accumulatedVolumeMl } = input;
  const dropsPerMinute = flowRateMlPerHour === null || dropFactorDropsPerMl === null
    ? null : Math.max(0, flowRateMlPerHour) * Math.max(0, dropFactorDropsPerMl) / 60;
  const preset = presetVolumeMl === null ? null : Math.max(0, presetVolumeMl);
  const accumulated = preset === null || accumulatedVolumeMl === null
    ? null : Math.min(preset, Math.max(0, accumulatedVolumeMl));
  return {
    dropsPerMinute,
    dropIntervalSeconds: dropsPerMinute === null ? null : dropsPerMinute > 0 ? 60 / dropsPerMinute : 0,
    completionPercentage: preset === null || accumulated === null ? null : preset > 0 ? accumulated / preset * 100 : 0,
    remainingVolumeMl: preset === null || accumulated === null ? null : preset - accumulated,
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
  if (presetVolumeMl === null || accumulatedVolumeMl === null || flowRateMlPerHour === null) return null;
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

export function infusionVisibleParameterIds(mode: InfusionMode): InfusionParameterId[] {
  return [
    ...BASE_PARAMETER_IDS.filter((id) => {
      if (id === "dropRate" && HIDE_DROP_RATE.has(mode)) return false;
      return true;
    }),
    ...(MODE_PARAMETER_IDS[mode] ?? []),
  ];
}

export const modeLabelKeys: Record<InfusionMode, I18nKey> = {
  dropRate: "infusion.mode.dropRate",
  volume: "infusion.mode.volume",
  weight: "infusion.mode.weight",
  drugLibrary: "infusion.mode.drugLibrary",
  program: "infusion.mode.program",
  timeVolume: "infusion.mode.timeVolume",
  neonatal: "infusion.mode.neonatal",
  micro: "infusion.mode.micro",
};

export const specialStateDefinitions: Record<InfusionSpecialState, ActiveSpecialState> = {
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

export const runStateLabelKeys: Record<InfusionRunState, I18nKey> = {
  running: "infusion.status.running",
  idle: "infusion.status.idle",
  paused: "infusion.status.paused",
  fault: "infusion.status.fault",
};

export function parameterDefinitions(
  telemetry: InfusionPumpTelemetry,
  visualization: InfusionVisualizationMetrics,
): Record<InfusionParameterId, ParameterDefinition> {
  return {
    dropRate: { id: "dropRate", labelKey: "infusion.parameter.dropRate", value: fixedOrUnknown(visualization.dropsPerMinute, 0), unit: "滴/分" },
    flowRate: { id: "flowRate", labelKey: "infusion.parameter.flowRate", value: fixedOrUnknown(telemetry.flowRateMlPerHour, 1), unit: "mL/h" },
    presetVolume: { id: "presetVolume", labelKey: "infusion.parameter.presetVolume", value: fixedOrUnknown(telemetry.presetVolumeMl, 0), unit: "mL" },
    remainingTime: { id: "remainingTime", labelKey: "infusion.parameter.remainingTime", value: resolveInfusionRemainingTime(telemetry) },
    pressure: { id: "pressure", labelKey: "infusion.parameter.pressure", value: fixedOrUnknown(telemetry.pressureKpa, 0), unit: "kPa" },
    infusionSetBrand: { id: "infusionSetBrand", labelKey: "infusion.parameter.infusionSetBrand", value: `${telemetry.infusionSetBrand} ${telemetry.dropFactorDropsPerMl ?? "--"}`, unit: "滴/mL" },
    accumulatedVolume: { id: "accumulatedVolume", labelKey: "infusion.parameter.accumulatedVolume", value: fixedOrUnknown(telemetry.accumulatedVolumeMl, 1), unit: "mL" },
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

export function localizedParameter(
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

export function initialLogs(locale: Locale): MachineLog[] {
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

export function initialInfusionPumpState(): InfusionPumpState {
  return {
    telemetry: emptyLiveTelemetry(),
    logs: [],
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
    runState: null,
    mode: null,
    specialState: null,
    runtimeSeconds: null,
    batteryPercent: null,
    faultCode: null,
    chargeState: null,
    flowRateMlPerHour: null,
    dropFactorDropsPerMl: null,
    presetVolumeMl: null,
    accumulatedVolumeMl: null,
    remainingTime: "",
    pressureKpa: null,
    pressureScaleMaxKpa: null,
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

export function isInfusionPumpState(value: unknown): value is InfusionPumpState {
  return Boolean(
    value
      && typeof value === "object"
      && "telemetry" in value
      && Array.isArray((value as InfusionPumpState).logs),
  );
}

function summary(state: InfusionPumpState): DeviceSummary {
  return {
    runState: state.telemetry.runState ?? "unknown",
    batteryPercent: state.telemetry.batteryPercent,
    alarmCount: (state.telemetry.faultCode ?? 0) !== 0 || state.telemetry.runState === "fault" ? 1 : 0,
    lastSync: state.lastSync,
  };
}

export function createInfusionCurrentAlarm(
  faultCode: number | null,
  lastSync: string,
  receivedAt = new Date(),
): MachineLog | null {
  if (faultCode === null || !Number.isInteger(faultCode) || faultCode <= 0 || faultCode > 20) return null;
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

export function reduceInfusionPumpState(
  value: unknown,
  event: DeviceEvent,
): DeviceModuleUpdate {
  const current = isInfusionPumpState(value) ? value : initialInfusionPumpState();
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

export function createInfusionPumpModuleState(): DeviceModuleUpdate {
  const state = initialInfusionPumpState();
  return { state, summary: summary(state) };
}

export const infusionPumpModule: DeviceModule = {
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
};
