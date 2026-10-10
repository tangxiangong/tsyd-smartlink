import { estimateInfusionBatteryPercent } from "./infusion-battery";
import type { DeviceFrame } from "./device-protocol";
import {
  AlarmLifecycle,
  type BatteryChargeState,
  type InfusionMode,
  type InfusionSpecialState,
  type LogEvent,
  type RunState,
} from "../services/types";

export const INFUSION_PROFILE_ID = 0x0002;
export const INFUSION_STATUS_OPCODE = 0x04;
export const INFUSION_STREAM_SAMPLE_OPCODE = 0x20;
export const INFUSION_LOG_EVENT_OPCODE = 0x30;
export const INFUSION_STORED_ACTION_MODULE = 0x01;
export const INFUSION_STORED_ALARM_MODULE = 0x02;
export const SUPPORTED_INFUSION_STORED_LOG_CODES = [
  0x0101, 0x0102, 0x0105, 0x0106, 0x0107, 0x0109, 0x010a,
  ...Array.from({ length: 20 }, (_, index) => 0x0201 + index),
] as readonly number[];
const modes: InfusionMode[] = ["dropRate", "volume", "weight", "drugLibrary", "program", "timeVolume", "neonatal", "micro"];

const infusionActionNames = [
  "",
  "开机",
  "关机",
  "开始冲洗",
  "冲洗完成",
  "开始输注",
  "停止输注",
  "开始预充",
  "停止预充",
  "开始 Bolus",
  "停止 Bolus",
  "静音",
  "修改速度",
  "开始反抽",
  "停止反抽",
] as const;

export interface InfusionTextChunk {
  kind: "infusionSetBrand" | "drug";
  total: number;
  offset: number;
  bytes: number[];
}

export interface InfusionTextAssembly {
  total: number;
  bytes: number[];
  received: boolean[];
}

export interface InfusionTelemetryPatch {
  generation?: number;
  runState?: RunState;
  mode?: InfusionMode;
  specialState?: InfusionSpecialState | null;
  runtimeSeconds?: number;
  batteryPercent?: number | null;
  faultCode?: number;
  chargeState?: BatteryChargeState;
  flowRateMlPerHour?: number;
  dropFactorDropsPerMl?: number;
  presetVolumeMl?: number;
  accumulatedVolumeMl?: number;
  remainingTimeSeconds?: number | null;
  pressureKpa?: number | null;
  pressureScaleMaxKpa?: number;
  heaterSetTemperatureC?: number | null;
  heaterCurrentTemperatureC?: number | null;
  drugConcentrationMgPerMl?: number | null;
  doseRateMicrogramsPerKgMinute?: number | null;
  weightKg?: number | null;
  currentStage?: number;
  configuredStages?: number;
  stageDelaySeconds?: number | null;
  totalInfusionTimeSeconds?: number | null;
  infusedTimeSeconds?: number | null;
  textChunk?: InfusionTextChunk;
  programStage?: { index: number; configured: boolean; durationSeconds: number; volumeMl: number; flowRateMlPerHour: number };
}

export function decodeInfusionFrame(frame: DeviceFrame): InfusionTelemetryPatch | null {
  if (frame.profileId !== INFUSION_PROFILE_ID) return null;
  const payload = frame.payload;
  if (frame.opcode === INFUSION_STATUS_OPCODE) return status(payload);
  if (frame.opcode !== INFUSION_STREAM_SAMPLE_OPCODE) return null;
  return sample(payload);
}

export function decodeInfusionLogFrame(frame: DeviceFrame, sessionId: string): LogEvent | null {
  if (frame.profileId !== INFUSION_PROFILE_ID || frame.opcode !== INFUSION_LOG_EVENT_OPCODE || frame.payload.length !== 8) return null;
  const levels = ["INFO", "WARN", "ERROR", "DEBUG"] as const;
  const level = levels[frame.payload[0]];
  if ((level !== "WARN" && level !== "ERROR") || frame.payload[1] !== 1) return null;
  const code = u16(frame.payload, 2);
  const arg0 = u16(frame.payload, 4);
  const arg1 = u16(frame.payload, 6);
  const isAlarm = code >= 0x0201 && code <= 0x0214;
  if (!isAlarm) return null;
  const label = infusionAlarmName(code - 0x0200);
  return { sessionId, level, module: "输液泵", eventName: label, code, arg0, arg1, summary: `设备报警：${label}`, alarmLifecycle: AlarmLifecycle.Transient };
}

export function infusionAlarmName(alarm: number): string {
  return ["", "下气泡报警", "泵门开启", "下游阻塞", "上游阻塞", "输液完成", "输液速度异常", "电池电量耗尽", "主从通信异常", "上气泡传感器故障", "上压力传感器故障", "温度过高", "系统故障", "泵故障", "上气泡报警", "下气泡传感器故障", "下压力传感器故障", "电池电量低", "加热器故障", "交流电源断开", "长时间未操作"][alarm] ?? "设备报警";
}

export function infusionAlarmLevel(alarm: number): "WARN" | "ERROR" {
  return alarm >= 1 && alarm <= 16 ? "ERROR" : "WARN";
}

export function infusionStoredLogModuleLabel(module: number): string {
  if (module === INFUSION_STORED_ACTION_MODULE) return "输液操作";
  if (module === INFUSION_STORED_ALARM_MODULE) return "输液报警";
  throw new Error("输液泵日志模块无效");
}

export function infusionStoredLogEventName(code: number): string {
  if (code >= 0x0101 && code <= 0x010e) return infusionActionNames[code - 0x0100];
  if (code >= 0x0201 && code <= 0x0214) return infusionAlarmName(code - 0x0200);
  throw new Error("输液泵日志事件无效");
}

export function infusionStoredLogSummary(code: number, arg0: number, arg1: number): string {
  const eventName = infusionStoredLogEventName(code);
  if (code >= 0x0200) return `设备报警：${eventName}`;
  const decimal = (value: number) => `${(value / 10).toFixed(1)} mL`;
  switch (code) {
    case 0x0103: return `开始冲洗：速度 ${decimal(arg0)}/h`;
    case 0x0104: return `冲洗完成：冲洗量 ${decimal(arg0)}`;
    case 0x0105: {
      const mode = ["滴数模式", "容量模式", "体重模式", "药物模式", "程序模式", "时间容量模式", "新生儿模式", "微量模式"][arg0];
      return mode ? `开始输注：${mode}` : "开始输注";
    }
    case 0x0106: return `停止输注：累计输注 ${decimal(arg0)}`;
    case 0x0107: return `开始预充：速度 ${decimal(arg0)}/h`;
    case 0x0109: return arg1 > 0
      ? `开始 Bolus：速度 ${decimal(arg0)}/h，单次剂量 ${arg1} mL`
      : `开始 Bolus：速度 ${decimal(arg0)}/h`;
    case 0x010c: return `修改速度：${decimal(arg0)}/h`;
    case 0x010d: return `开始反抽：速度 ${decimal(arg0)}/h`;
    case 0x010e: return `停止反抽：反抽量 ${decimal(arg0)}`;
    default: return `设备操作：${eventName}`;
  }
}

function status(payload: Uint8Array): InfusionTelemetryPatch | null {
  if (payload.length !== 11) return null;
  const state = (["idle", "running", "paused"] as RunState[])[payload[0]];
  const mode = modes[payload[1]];
  const chargeState = (["notCharging", "charging", "complete"] as BatteryChargeState[])[payload[10]];
  const faultCode = u16(payload, 8);
  if (!state || !mode || !chargeState || faultCode > 20) return null;
  return {
    runState: state,
    mode,
    runtimeSeconds: u32(payload, 2),
    batteryPercent: estimateInfusionBatteryPercent(u16(payload, 6)),
    faultCode,
    chargeState,
  };
}

function sample(payload: Uint8Array): InfusionTelemetryPatch | null {
  if (payload.length < 4 || payload[0] !== 1) return null;
  const generation = payload[2];
  if (payload[1] === 0) {
    if (payload.length !== 32 || !modes[payload[4]] || payload[5] > 0x0f || (payload[3] >> 3) > 20) return null;
    const runState = (["idle", "running", "paused"] as const)[payload[5] >> 2];
    const faultCode = payload[3] >> 3;
    if (!runState) return null;
    return {
      generation,
      runState,
      mode: modes[payload[4]],
      specialState: ([null, "kvo", "bolus", "prime"] as const)[payload[5] & 0x03],
      faultCode,
      dropFactorDropsPerMl: u16(payload, 6),
      flowRateMlPerHour: u32(payload, 8) / 100,
      presetVolumeMl: u32(payload, 12) / 10,
      accumulatedVolumeMl: u32(payload, 16) / 10,
      remainingTimeSeconds: optionalU32(payload, 20),
      pressureKpa: payload[3] & 1 ? u16(payload, 24) / 10 : null,
      pressureScaleMaxKpa: u16(payload, 26) / 10,
      heaterSetTemperatureC: payload[3] & 2 ? heaterSetTemperature(u16(payload, 28)) : null,
      heaterCurrentTemperatureC: payload[3] & 4 ? heaterCurrentTemperature(u16(payload, 30)) : null,
    };
  }
  if (payload[1] === 1) {
    if (payload.length !== 28 || payload[14] > 7 || payload[15] > 8) return null;
    return {
      generation,
      drugConcentrationMgPerMl: optionalU32(payload, 4, 100),
      doseRateMicrogramsPerKgMinute: optionalU32(payload, 8, 100),
      weightKg: optionalU16(payload, 12, 10),
      currentStage: payload[14],
      configuredStages: payload[15],
      stageDelaySeconds: optionalU32(payload, 16),
      totalInfusionTimeSeconds: optionalU32(payload, 20),
      infusedTimeSeconds: optionalU32(payload, 24),
    };
  }
  if (payload[1] === 2) {
    if (payload.length < 7 || payload.length > 32 || payload[4] > 1) return null;
    const total = payload[5];
    const offset = payload[6];
    if (offset + payload.length - 7 > total) return null;
    return {
      generation,
      textChunk: {
        kind: payload[4] === 0 ? "infusionSetBrand" : "drug",
        total,
        offset,
        bytes: [...payload.slice(7)],
      },
    };
  }
  if (payload[1] === 3) {
    if (payload.length !== 18 || payload[4] > 7 || payload[5] > 1) return null;
    return {
      generation,
      programStage: {
        index: payload[4],
        configured: payload[5] === 1,
        durationSeconds: u32(payload, 6),
        volumeMl: u32(payload, 10) / 10,
        flowRateMlPerHour: u32(payload, 14) / 100,
      },
    };
  }
  return null;
}

export function appendInfusionTextChunk(
  current: InfusionTextAssembly | undefined,
  chunk: InfusionTextChunk,
): { assembly: InfusionTextAssembly; complete: boolean; text: string } {
  const assembly = !current || current.total !== chunk.total || chunk.offset === 0
    ? {
        total: chunk.total,
        bytes: new Array<number>(chunk.total).fill(0),
        received: new Array<boolean>(chunk.total).fill(false),
      }
    : {
        total: current.total,
        bytes: [...current.bytes],
        received: [...current.received],
      };
  for (let index = 0; index < chunk.bytes.length; index += 1) {
    const target = chunk.offset + index;
    assembly.bytes[target] = chunk.bytes[index] & 0xff;
    assembly.received[target] = true;
  }
  const complete = assembly.received.every(Boolean);
  return {
    assembly,
    complete,
    text: complete ? decodeUtf8(Uint8Array.from(assembly.bytes)) : "",
  };
}

function heaterSetTemperature(raw: number): number | null {
  // The pump stores °C × 10, but existing schema-1 firmware multiplies it by 10 again.
  // Accept that known encoding only within the supported 30–47 °C setting range.
  if (raw >= 300 && raw <= 470) return raw / 10;
  if (raw >= 3000 && raw <= 4700 && raw % 10 === 0) return raw / 100;
  return null;
}

function heaterCurrentTemperature(raw: number): number | null {
  const signed = raw >= 0x8000 ? raw - 0x10000 : raw;
  // The sensor reports -300 when absent; firmware can still assert the valid bit.
  // Match the firmware's sensor range (-20 inclusive to 100 °C exclusive).
  return signed >= -200 && signed < 1000 ? signed / 10 : null;
}

function u16(bytes: Uint8Array, offset: number): number { return bytes[offset] | bytes[offset + 1] << 8; }
function u32(bytes: Uint8Array, offset: number): number { return (bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16 | bytes[offset + 3] << 24) >>> 0; }
function optionalU16(bytes: Uint8Array, offset: number, divisor = 1): number | null { const value = u16(bytes, offset); return value === 0xffff ? null : value / divisor; }
function optionalU32(bytes: Uint8Array, offset: number, divisor = 1): number | null { const value = u32(bytes, offset); return value === 0xffffffff ? null : value / divisor; }

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return decodeURIComponent(Array.from(bytes, (byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""));
  } catch {
    return "";
  }
}
