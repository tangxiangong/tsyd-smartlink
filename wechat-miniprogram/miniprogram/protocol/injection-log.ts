import { INJECTION_DOSE_UNITS, INJECTION_MODE_NAMES, INJECTION_SYRINGE_SIZES } from "./injection-protocol";
/** Record page text from firmware `UI_Record.c`, indexed by stored event. */
export const INJECTION_LOG_EVENTS = ["开机", "关机", "开始输液", "输液暂停", "修改输液参数", "电池电量偏低", "电池耗尽", "恢复出厂设置", "快排开始", "快排停止", "手动bolus开始", "手动bolus停止", "阶段更新", "自动bolus开始", "自动bolus停止", "输液完成"] as const;
export const INJECTION_LOG_MODULES = ["通道 A", "通道 B", "通道 C", "系统"] as const;
export const INJECTION_LOG_CODES = Array.from({length:4},(_,channel)=>Array.from({length:16},(_,event)=>((channel+1)<<8)|(event+1))).flat();
export const injectionLogModule = (module:number) => INJECTION_LOG_MODULES[module-1] ?? "未知通道";
export const injectionLogEvent = (code:number) => INJECTION_LOG_EVENTS[(code & 255)-1] ?? "未知事件";
/** Record detail page values; dose applies to drug/weight modes, stages to program mode. */
export type InjectionLogDetail = { rate:number; vtbd:number; total:number; dose:number; syringeSize:number; pressureLevel:number; doseUnit:number; stage:number; stageCount:number; brand:string };
const hundredths = (value:number) => `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;
/** Same wording and order as the desktop Rust `InjectionLogDetail::summary`. */
export function injectionLogDetailSummary(mode:number, d:InjectionLogDetail): string {
  const parts = [`速度 ${hundredths(d.rate)} mL/h`, `待入量 ${hundredths(d.vtbd)} mL`, `已入量 ${hundredths(d.total)} mL`];
  if (mode === 3 || mode === 4) parts.push(`剂量 ${hundredths(d.dose)}${INJECTION_DOSE_UNITS[d.doseUnit] ? ` ${INJECTION_DOSE_UNITS[d.doseUnit]}` : ""}`);
  if (d.pressureLevel <= 20) parts.push(`压力等级 ${50 + d.pressureLevel * 5} kPa`);
  const size = INJECTION_SYRINGE_SIZES[d.syringeSize];
  const syringe = [d.brand.trim(), size === undefined ? "" : `${size} mL`].filter(Boolean).join(" ");
  if (syringe) parts.push(`注射器 ${syringe}`);
  if (mode === 5 && d.stageCount >= 1 && d.stageCount <= 12 && d.stage < d.stageCount) parts.push(`阶段 ${d.stage + 1}/${d.stageCount}`);
  return parts.join("；");
}
/** 组合历史记录保存的触发方式、模式和给药参数。
 * @param code 含通道与事件类型的历史记录编号。
 * @param trigger 触发类别：自动、手动或报警。
 * @param mode 设备保存的给药模式编号。
 * @param detail 该条记录的给药参数快照，可缺省。
 * @returns 与事件标题配套的记录摘要。
 */
export function injectionLogSummary(code: number, trigger: number, mode: number, detail?: InjectionLogDetail | null): string {
  const cause = (code & 0xff) === 4 && trigger === 2
    ? "报警触发暂停（记录未保存报警类型）"
    : `触发方式：${["自动", "手动", "报警"][trigger] ?? "未知原因"}`;
  const parts = [cause, INJECTION_MODE_NAMES[mode] ?? "未知模式"];
  if (detail) parts.push(injectionLogDetailSummary(mode, detail));
  return parts.join("；");
}
