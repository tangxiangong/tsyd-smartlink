import { estimateInfusionBatteryPercent } from "./infusion-battery";
import { AlarmLifecycle } from "../services/types";
/** Profile 0x0003: TS-1002 A/B/C syringe pumps. All multibyte fields are LE. */
export const INJECTION_PROFILE_ID = 3;
export const INJECTION_MODE_NAMES = ["速度模式", "微量模式", "时间模式", "药物模式", "体重模式", "编程模式", "间断给药", "新生儿模式"] as const;
export const INJECTION_MODE_NAMES_EN = ["Normal Mode", "Micro Mode", "Time Mode", "Drug Mode", "Weight Mode", "Program Mode", "Intermittent", "Newborn mode"] as const;
export const INJECTION_SYRINGE_SIZES = [1, 2, 5, 10, 20, 30, 50] as const;
const INJECTION_NORMAL_RATE_LIMITS = [50, 100, 250, 500, 1000, 1500, 2500] as const;
const INJECTION_MICRO_RATE_LIMITS = [2, 4, 10, 20, 40, 60, 100] as const;
const INJECTION_NEWBORN_RATE_LIMITS = [1, 2, 5, 10, 20, 30, 50] as const;
export function injectionRateLimit(mode: number, syringeSize: number | null | undefined): number | null {
  const index = INJECTION_SYRINGE_SIZES.indexOf(syringeSize as typeof INJECTION_SYRINGE_SIZES[number]);
  if (index < 0) return null;
  return (mode === 1 ? INJECTION_MICRO_RATE_LIMITS : mode === 7 ? INJECTION_NEWBORN_RATE_LIMITS : INJECTION_NORMAL_RATE_LIMITS)[index];
}
const ALARMS = ["", "电池欠压", "市电掉电", "压力预报警", "暂停超时", "输液完成预报警", "校准完成", "压力跌落", "药物将尽", "开门", "电池损坏", "电池耗尽", "供电异常", "上游管路堵塞", "下游管路堵塞", "上端压力传感器错误", "下端压力传感器错误", "电机错误", "管路有气泡", "注射完毕 KVO", "药物已尽", "注射器爪夹错误", "顶点错误", "压杆错误", "参数错误", "注射器未校准", "滑块锁紧错误", "注射器未安装", "拉开推把失败", "注射器尺寸错误", "", "内部通信错误"];
const ALARMS_EN = ["", "Low battery", "AC disconnected", "Pressure pre-alarm", "Pause timeout", "Infusion completion pre-alarm", "Calibration complete", "Pressure dropped", "Syringe nearly empty", "Door open", "Battery failure", "Battery depleted", "Power fault", "Upstream occlusion", "Downstream occlusion", "Upstream pressure sensor fault", "Downstream pressure sensor fault", "Motor fault", "Air in line", "Infusion complete / KVO", "Syringe empty", "Syringe clamp fault", "Plunger contact fault", "Pressure bar fault", "Parameter fault", "Syringe not calibrated", "Slider lock fault", "Syringe not installed", "Plunger retraction failed", "Syringe size fault", "", "Internal communication fault"];
export function injectionAlarmName(id: number, english = false): string { return (english ? ALARMS_EN : ALARMS)[id] || (english ? "Unknown alarm" : "未知报警"); }
export function injectionModel(name: string): { model: string; channels: 1 | 2 | 3 } | null {
  const match = /^TS-1002([ABC])(H)?(?=$|\d{8}$)/.exec(name.trim().toUpperCase().replace(/-SETUP$/, ""));
  return match ? { model: `TS-1002${match[1]}${match[2] ?? ""}`, channels: ({ A: 1, B: 2, C: 3 } as const)[match[1] as "A" | "B" | "C"] } : null;
}
export type InjectionStatus = { state: number; channelCount: number; runtimeSeconds: number; batteryMv: number | null; faultCode: number; chargeState: number };
export type InjectionLive = { connected: boolean; installed: boolean; activated: boolean; mode: number; state: number; special: number; alarm: number; rate: number | null; vtbi: number | null; infused: number | null; remaining: number | null; pressure: number | null; pressureLimit: number | null; syringeSize: number | null; doseUnit: number | null; concentrationUnit: number | null };
/**
 * 补充当前通道同一状态帧中有效的压力读数，保留通知所需的通道和报警名。
 * @param event 包含通道名的报警标题。
 * @param live 当前通道上报的实时状态。
 * @param english 是否显示英文说明。
 * @returns 可用于当前报警通知的摘要。
 */
export function injectionCurrentAlarmSummary(event: string, live?: InjectionLive | null, english = false): string {
  if (!live?.connected || ![3, 7, 13, 14].includes(live.alarm) || live.pressure == null) return event;
  return english ? `${event} · Current pressure ${live.pressure} kPa` : `${event}，当前压力 ${live.pressure} kPa`;
}
export type InjectionMode = { alarmMask: number; dose: number | null; concentration: number | null; weight: number | null; interval: number | null; intervalVolume: number | null; stage: number | null; stageCount: number; doseUnit: number | null; concentrationUnit: number | null };
export type InjectionStage = { index: number; enabled: boolean; seconds: number | null; volume: number | null; rate: number | null };
export type InjectionPatch =
  | { kind: "status"; status: InjectionStatus }
  | { kind: "live"; channel: number; generation: number; live: InjectionLive }
  | { kind: "mode"; channel: number; generation: number; mode: InjectionMode }
  | { kind: "stage"; channel: number; generation: number; stage: InjectionStage }
  | { kind: "text"; channel: number; generation: number; textKind: number; total: number; offset: number; bytes: number[] };
const u16 = (p: number[], i: number) => p[i] | p[i + 1] << 8;
const u32 = (p: number[], i: number) => (p[i] | p[i + 1] << 8 | p[i + 2] << 16 | p[i + 3] << 24) >>> 0;
const n16 = (p: number[], i: number, scale = 1) => u16(p, i) === 0xffff ? null : u16(p, i) / scale;
const n32 = (p: number[], i: number, scale = 1) => u32(p, i) === 0xffffffff ? null : u32(p, i) / scale;
const unit = (value: number, count: number) => value === 0xff ? null : value < count ? value : undefined;
const validAlarm = (id: number) => id >= 0 && id <= 31 && id !== 30;
export function decodeInjectionFrame(frame: { profileId: number; opcode: number; payload: ArrayLike<number> }): InjectionPatch | null {
  if (frame.profileId !== INJECTION_PROFILE_ID) return null;
  const p = Array.from(frame.payload);
  if (p.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return null;
  if (frame.opcode === 4) {
    if (p.length !== 11 || p[0] > 2 || p[1] < 1 || p[1] > 3 || p[10] > 2) return null;
    const faultCode = u16(p, 8), alarm = faultCode & 255, channel = faultCode >>> 8;
    if (faultCode !== 0 && (channel < 1 || channel > p[1] || alarm === 0 || !validAlarm(alarm))) return null;
    return { kind: "status", status: { state: p[0], channelCount: p[1], runtimeSeconds: u32(p, 2), batteryMv: u16(p, 6) === 0 ? null : n16(p, 6), faultCode, chargeState: p[10] } };
  }
  if (frame.opcode !== 0x20 || p.length < 4 || p.length > 32 || p[0] !== 1 || p[2] > 2) return null;
  const header = { channel: p[2], generation: p[3] };
  if (p[1] === 0) {
    const doseUnit = unit(p[30], 55), concentrationUnit = unit(p[31], 20);
    if (p.length !== 32 || (p[4] & ~7) !== 0 || p[5] > 7 || (p[6] & ~15) !== 0 || (p[6] & 3) > 2 || !validAlarm(p[7]) || doseUnit === undefined || concentrationUnit === undefined) return null;
    const size = n16(p, 28);
    if (size !== null && ![1, 2, 5, 10, 20, 30, 50].includes(size)) return null;
    return { kind: "live", ...header, live: { connected: Boolean(p[4] & 1), installed: Boolean(p[4] & 2), activated: Boolean(p[4] & 4), mode: p[5], state: p[6] & 3, special: p[6] >>> 2, alarm: p[7], rate: n32(p, 8, 100), vtbi: n32(p, 12, 100), infused: n32(p, 16, 100), remaining: n32(p, 20), pressure: n16(p, 24, 10), pressureLimit: n16(p, 26, 10), syringeSize: size, doseUnit, concentrationUnit } };
  }
  if (p[1] === 1) {
    const doseUnit = unit(p[30], 55), concentrationUnit = unit(p[31], 20);
    if (p.length !== 32 || p[29] > 12 || (p[28] !== 255 && p[28] >= 12) || doseUnit === undefined || concentrationUnit === undefined || (u32(p, 4) & 0x40000001) !== 0) return null;
    return { kind: "mode", ...header, mode: { alarmMask: u32(p, 4), dose: n32(p, 8, 100), concentration: n32(p, 12, 100), weight: n32(p, 16, 100), interval: n32(p, 20), intervalVolume: n32(p, 24, 100), stage: p[28] === 255 ? null : p[28], stageCount: p[29], doseUnit, concentrationUnit } };
  }
  if (p[1] === 2) {
    if (p.length < 7 || p[4] > 1 || p[5] > 75 || p[6] > p[5] || p[6] + p.length - 7 > p[5]) return null;
    return { kind: "text", ...header, textKind: p[4], total: p[5], offset: p[6], bytes: p.slice(7) };
  }
  if (p[1] === 3) {
    if (p.length !== 18 || p[4] >= 12 || p[5] > 1) return null;
    return { kind: "stage", ...header, stage: { index: p[4], enabled: Boolean(p[5]), seconds: n32(p, 6), volume: n32(p, 10, 100), rate: n32(p, 14, 100) } };
  }
  return null;
}
type TextAssembly = { total: number; bytes: number[]; received: boolean[] };
export type InjectionChannel = { generation: number | null; live: InjectionLive | null; mode: InjectionMode | null; brand: string | null; drug: string | null; stages: Array<InjectionStage | null>; texts: Partial<Record<number, TextAssembly>>; lastSampleMs: number | null };
export type InjectionState = { status: InjectionStatus | null; channels: InjectionChannel[]; lastSync: string };
export function emptyInjectionChannel(): InjectionChannel { return { generation: null, live: null, mode: null, brand: null, drug: null, stages: Array<null>(12).fill(null), texts: {}, lastSampleMs: null }; }
export function emptyInjectionState(): InjectionState { return { status: null, channels: Array.from({ length: 3 }, emptyInjectionChannel), lastSync: "--" }; }
export function reduceInjection(state: InjectionState, patch: InjectionPatch, now = Date.now()): InjectionState {
  if (patch.kind === "status") return {
    ...state,
    status: patch.status,
    channels: state.channels.map((channel, index) => index < patch.status.channelCount ? channel : emptyInjectionChannel()),
    lastSync: new Date(now).toLocaleTimeString(),
  };
  if (patch.channel >= (state.status?.channelCount ?? 3)) return state;
  const channels = [...state.channels], previous = channels[patch.channel];
  const channel = { ...(previous.generation !== null && previous.generation !== patch.generation ? emptyInjectionChannel() : previous), generation: patch.generation };
  if (patch.kind === "live") { channel.live = patch.live; channel.lastSampleMs = now; }
  if (patch.kind === "mode") channel.mode = patch.mode;
  if (patch.kind === "stage") { channel.stages = [...channel.stages]; channel.stages[patch.stage.index] = patch.stage; }
  if (patch.kind === "text") {
    const old = channel.texts[patch.textKind];
    if (patch.offset !== 0 && (!old || old.total !== patch.total)) return state;
    const next = patch.offset === 0 ? { total: patch.total, bytes: Array<number>(patch.total).fill(0), received: Array<boolean>(patch.total).fill(false) }
      : { total: old!.total, bytes: [...old!.bytes], received: [...old!.received] };
    patch.bytes.forEach((byte, index) => { next.bytes[patch.offset + index] = byte; next.received[patch.offset + index] = true; });
    channel.texts = { ...channel.texts, [patch.textKind]: next };
    if (next.received.every(Boolean)) {
      try {
        const text = decodeURIComponent(next.bytes.map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join(""));
        if (/[\u0000-\u001f\u007f]/.test(text)) return state;
        if (patch.textKind === 0) channel.brand = text; else channel.drug = text.replace(/^氧化钠(?=\s*$)/, "氯化钠");
      } catch { return state; }
    }
  }
  channels[patch.channel] = channel;
  return { ...state, channels, lastSync: new Date(now).toLocaleTimeString() };
}
export function injectionValue(value: number | null | undefined, unit = ""): string { return value == null ? "--" : `${Number(value.toFixed(2))}${unit ? ` ${unit}` : ""}`; }
export function injectionDuration(value: number | null | undefined): string { return value == null ? "--" : `${Math.floor(value / 3600).toString().padStart(2, "0")}:${Math.floor(value % 3600 / 60).toString().padStart(2, "0")}:${Math.floor(value % 60).toString().padStart(2, "0")}`; }

export const INJECTION_CONCENTRATION_UNITS = ["ng/mL", "ug/mL", "mg/mL", "g/mL", "mL/mL", "U/mL", "kU/mL", "nmol/mL", "mol/mL", "kmol/mL", "ng", "ug", "mg", "g", "mL", "U", "kU", "nmol", "mol", "kmol"] as const;

export const INJECTION_DOSE_UNITS = ["g/kg/min", "g/min", "g/kg/h", "g/kg/24h", "g/h", "g/24h", "ug/kg/min", "ug/min", "ug/kg/h", "ug/kg/24h", "ug/h", "ug/24h", "mg/kg/min", "mg/min", "mg/kg/h", "mg/kg/24h", "mg/h", "mg/24h", "ng/kg/min", "ng/min", "ng/kg/h", "ng/kg/24h", "ng/h", "ng/24h", "U/kg/min", "U/min", "U/kg/h", "U/kg/24h", "U/h", "U/24h", "kU/kg/min", "kU/min", "kU/kg/h", "kU/kg/24h", "kU/h", "kU/24h", "ml/h", "nmol/kg/min", "nmol/min", "nmol/kg/h", "nmol/kg/24h", "nmol/h", "nmol/24h", "mol/kg/min", "mol/min", "mol/kg/h", "mol/kg/24h", "mol/h", "mol/24h", "kmol/kg/min", "kmol/min", "kmol/kg/h", "kmol/kg/24h", "kmol/h", "kmol/24h"] as const;

export function injectionBatteryPercent(state: InjectionState | null | undefined): number | null {
  return estimateInfusionBatteryPercent(state?.status?.batteryMv ?? 0);
}

/** Existing LOG_EVENT envelope: module 1, channel encoded in the alarm code. */
export function decodeInjectionLogFrame(frame: { profileId: number; opcode: number; payload: ArrayLike<number> }, sessionId: string) {
  if (frame.profileId !== INJECTION_PROFILE_ID || frame.opcode !== 0x30) return null;
  const p = Array.from(frame.payload);
  if (p.length !== 8 || p.some((b) => !Number.isInteger(b) || b < 0 || b > 255) || p[1] !== 1) return null;
  const code = u16(p, 2), offset = code - 0x0300;
  const channel = Math.floor(offset / 32), alarm = offset % 32;
  if (channel < 0 || channel > 2 || alarm <= 0 || !validAlarm(alarm)
      || p[0] !== (alarm >= 9 ? 2 : 1) || u16(p, 4) !== 0 || u16(p, 6) !== 0) return null;
  const eventName = `通道 ${String.fromCharCode(65 + channel)}：${injectionAlarmName(alarm)}`;
  return { sessionId, level: alarm >= 9 ? "ERROR" as const : "WARN" as const,
    module: "注射泵", eventName, code, arg0: 0, arg1: 0,
    summary: eventName, alarmLifecycle: AlarmLifecycle.Transient as const };
}
