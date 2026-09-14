export const INJECTION_LOG_EVENTS = ["开机", "关机", "开始注射", "暂停注射", "修改参数", "电池电量低", "电池耗尽", "恢复出厂设置", "开始快排（暂停）", "停止快排（暂停）", "开始快排（注射中）", "停止快排（注射中）", "阶段更新", "开始自动 Bolus", "停止自动 Bolus", "注射完成"] as const;
export const INJECTION_LOG_MODULES = ["通道 A", "通道 B", "通道 C", "系统"] as const;
export const INJECTION_LOG_CODES = Array.from({length:4},(_,channel)=>Array.from({length:16},(_,event)=>((channel+1)<<8)|(event+1))).flat();
export const injectionLogModule = (module:number) => INJECTION_LOG_MODULES[module-1] ?? "未知通道";
export const injectionLogEvent = (code:number) => INJECTION_LOG_EVENTS[(code & 255)-1] ?? "未知事件";
export const injectionLogSummary = (code:number, trigger:number, mode:number) => `${injectionLogEvent(code)}；${["自动", "手动", "报警触发"][trigger] ?? "未知原因"}；${["速度模式", "微量模式", "时间模式", "药物模式", "体重模式", "编程模式", "间断给药", "新生儿模式"][mode] ?? "未知模式"}`;
