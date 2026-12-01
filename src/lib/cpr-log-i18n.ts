import type { Locale } from "./i18n";
import type { MachineLog } from "./types";

export const SUPPORTED_CPR_LOG_CODES = [
    0x0101, 0x0102, 0x0103, 0x0104, 0x0105, 0x0106, 0x0107, 0x0108, 0x0109, 0x010a, 0x010b, 0x010c, 0x010d, 0x010e, 0x010f, 0x0110,
    0x0201, 0x0202, 0x0203, 0x0204,
    0x0301, 0x0302, 0x0303, 0x0304, 0x0305, 0x0306,
    0x0401, 0x0402, 0x0403, 0x0404, 0x0405,
    0x0501, 0x0502, 0x0503,
    0x0601, 0x0602, 0x0603, 0x0604, 0x0605, 0x0606, 0x0607, 0x0608, 0x0609, 0x060a, 0x060b,
    0x0701, 0x0702, 0x0703, 0x0704, 0x0705, 0x0706, 0x0707, 0x0708, 0x0709, 0x070a,
] as const;

const supportedCprLogCodes = new Set<number>(SUPPORTED_CPR_LOG_CODES);

type CprLogDescription = {
  module: string;
  event: string;
  summary: string;
};

const MODULE_LABELS = {
  en: ["", "Compression Control", "Ventilation Control", "Battery Management", "EtCO₂ Monitoring", "Wireless Communication", "System", "Wired Handle"],
  "zh-CN": ["", "按压控制", "通气控制", "电池管理", "EtCO₂ 监测", "无线通信", "系统", "有线手柄"],
} as const;

/** 规范日志模块目录的显示名；`moduleId` 从 1 起，与固件 `module_id` 一致。 */
export function logModuleLabel(moduleId: number, locale: Locale): string {
  const labels = locale === "en" ? MODULE_LABELS.en : MODULE_LABELS["zh-CN"];
  return labels[moduleId] ?? "";
}

function moduleLabel(code: number, locale: Locale): string {
  const label = logModuleLabel((code >> 8) & 0xff, locale);
  if (!label) throw new Error(`Unsupported CPR log module for code ${code}`);
  return label;
}

function activeAlarmName(id: number, english: boolean): string {
  const names = english
    ? ["Device alarm", "Position sensor fault", "Position sensor A fault", "Position sensor B fault", "Motor fault", "Low battery warning", "Wireless connection failed", "Battery depleted", "EtCO₂ module disconnected", "Compression fault", "Ventilation fault", "Battery communication fault", "System error: master-slave SPI communication fault"]
    : ["设备报警", "位置传感器异常", "位置传感器 A 异常", "位置传感器 B 异常", "电机故障", "低电量警告", "无线连接失败", "电池耗尽", "呼末 CO₂ 模组未连接", "按压异常", "通气异常", "电池通信异常", "系统错误：主从 SPI 通信异常"];
  return names[id] ?? names[0];
}

function eventLabel(code: number, arg0: number, arg1: number, locale: Locale): string {
  const english = locale === "en";
  switch (code) {
    case 0x0110: return english ? "Compression fault" : "按压异常";
    case 0x0306: return english ? "Battery communication fault" : "电池通信异常";
    case 0x0405: return english ? "Ventilation fault" : "通气异常";
    case 0x060b: return activeAlarmName(arg0 & 0xff, english);
    case 0x0708: return english ? "Handle power control failed" : "手柄供电控制失败";
    case 0x0709: return english ? "Handle power control restored" : "手柄供电控制恢复";
    case 0x070a: return english ? "Handle communication restored" : "手柄通信恢复";
    case 0x010c: return english ? "Position sensor fault" : "位置传感器异常";
    case 0x010d: return english ? "Position sensor A fault" : "位置传感器 A 异常";
    case 0x010e: return english ? "Position sensor B fault" : "位置传感器 B 异常";
    case 0x010f: return english ? "Motor fault" : "电机故障";
    case 0x0304: return english ? "Low battery warning" : "低电量警告";
    case 0x0305: return english ? "Battery depleted" : "电池耗尽";
    case 0x0404: return english ? "EtCO₂ module disconnected" : "呼末 CO₂ 模组未连接";
    case 0x0503: return english ? "Wireless connection failed" : "无线连接失败";

    case 0x0101: return english ? "Compression Hardware Fault" : "按压硬件故障";
    case 0x0102: return english ? "Invalid Compression Parameters" : "按压参数异常";
    case 0x0103: return english ? "Compression Setting Changed" : "按压参数变更";
    case 0x0104: return english ? "Compression Cycle Record" : "按压周期记录";
    case 0x0105: return english ? "Compression Mode Changed" : "按压模式变更";
    case 0x0106: return english ? "Compression-Ventilation Coordination" : "按压通气联动";
    case 0x0107: return english ? "Compression Stopped" : "按压停止";
    case 0x0108: return english ? "Compression Sensor Ready" : "按压传感器就绪";
    case 0x0109: return english ? "Compression Homing" : "按压归位";
    case 0x010a: return english ? "Motor Communication" : "电机通信";
    case 0x010b: return english ? "Compression Sensor Fault" : "按压传感器异常";
    case 0x0201: return english ? "Ventilation Hardware Fault" : "通气硬件故障";
    case 0x0202: return english ? "Ventilation Setting Changed" : "通气参数变更";
    case 0x0204: return english ? "Airway Positioning Retry" : "气道切换重试";
    case 0x0203: return english ? "Ventilation Output Record" : "通气输出记录";
    case 0x0301: return english ? "Low Battery" : "低电量";
    case 0x0302: return english ? "Battery Hot-Swap" : "电池热插拔";
    case 0x0303: return english ? "Charging State" : "充电状态";
    case 0x0401: return english ? "CO₂ Hardware Fault" : "CO₂ 硬件故障";
    case 0x0402: return english ? "CO₂ Sample" : "CO₂ 采样";
    case 0x0403: return english ? "CO₂ State Changed" : "CO₂ 状态变更";
    case 0x0501: return english ? "Wireless Link State" : "无线链路状态";
    case 0x0502: return english ? "Wireless Module Fault" : "无线模组故障";
    case 0x0601: return english ? "Initialization Complete" : "初始化完成";
    case 0x0602: return english ? "Power-On" : "开机";
    case 0x0603: return systemHardwareFaultEventLabel(arg0, arg1, english);
    case 0x0604: return english ? "Slave Communication Ready" : "从控通信就绪";
    case 0x0605: return english ? "Master-Slave SPI Communication Fault" : "系统错误：主从 SPI 通信异常";
    case 0x0606: return english ? "Operator Action" : "用户操作";
    case 0x0607: return english ? "Log Storage Fault" : "日志存储故障";
    case 0x0608: return english ? "Operator Interface Fault" : "操作界面故障";
    case 0x0609: return english ? "Safe Shutdown" : "安全关机";
    case 0x060a: return english ? "Peripheral State" : "外设状态";
    case 0x0701: return english ? "Handle Hot-Swap" : "手柄热插拔";
    case 0x0702: return english ? "Handle Power Changed" : "手柄电源变更";
    case 0x0703: return english ? "Handle Settings" : "手柄参数设置";
    case 0x0704: return english ? "Handle Start" : "手柄启动";
    case 0x0705: return english ? "Handle Stop" : "手柄停止";
    case 0x0706: return english ? "Handle Shutdown" : "手柄关机";
    case 0x0707: return english ? "Handle Communication Fault" : "手柄通信异常";
    default: throw new Error(`Unsupported CPR log event code ${code}`);
  }
}

function systemHardwareFaultEventLabel(arg0: number, arg1: number, english: boolean): string {
  const labels: Record<number, [string, string]> = {
    0xe001: ["系统异常处理故障", "System Exception Handler Fault"],
    0xe101: ["处理器不可屏蔽中断", "Processor Non-Maskable Interrupt"],
    0xe102: ["处理器硬故障", "Processor Hard Fault"],
    0xe103: ["处理器内存故障", "Processor Memory Fault"],
    0xe104: ["处理器总线故障", "Processor Bus Fault"],
    0xe105: ["处理器用法故障", "Processor Usage Fault"],
    0xe201: ["任务栈溢出", "Task Stack Overflow"],
    0xe202: ["系统内存不足", "System Out of Memory"],
    0xe203: ["系统配置故障", "System Configuration Fault"],
    0xe204: ["任务看门狗超时", "Task Watchdog Timeout"],
  };
  const resetLabel = labels[arg0];
  if (resetLabel) return resetLabel[english ? 1 : 0];

  const selfCheckLabels: Record<number, [string, string]> = {
    1: ["按压电机自检故障", "Compression Motor Self-Check Fault"],
    2: ["光耦传感器自检故障", "Optical Sensor Self-Check Fault"],
    3: ["LED板自检故障", "LED Board Self-Check Fault"],
    4: ["通气风扇自检故障", "Ventilation Fan Self-Check Fault"],
    5: ["从控板通信自检故障", "Slave Controller Communication Self-Check Fault"],
  };
  const selfCheckLabel = selfCheckLabels[arg1 & 0xff];
  if (selfCheckLabel) return selfCheckLabel[english ? 1 : 0];
  return english ? "System Hardware Fault" : "系统硬件故障";
}

function watchdogTimeoutSummary(taskMask: number, english: boolean): string {
  const taskLabels: Array<[number, string, string]> = [
    [1 << 0, "按压控制", "compression control"],
    [1 << 1, "光耦采集", "optical sensing"],
    [1 << 2, "操作界面", "operator interface"],
    [1 << 3, "电池管理", "battery management"],
    [1 << 4, "从控通信", "slave communication"],
    [1 << 5, "日志存储", "log storage"],
    [1 << 6, "调试通信", "debug communication"],
  ];
  const tasks = taskLabels
    .filter(([bit]) => (taskMask & bit) !== 0)
    .map(([, zh, en]) => english ? en : zh);
  if (tasks.length === 0) {
    return english
      ? "The system reset after a task watchdog timeout; the timed-out task was not recorded"
      : "系统因任务看门狗超时复位，未记录超时任务";
  }
  return english
    ? `The system reset after a task watchdog timeout. Timed-out tasks: ${tasks.join(", ")}`
    : `系统因任务看门狗超时复位，超时任务：${tasks.join("、")}`;
}

function systemHardwareFaultSummary(arg0: number, arg1: number, english: boolean): string {
  switch (arg0) {
    case 0xe001: return english ? "The system entered its exception handler and reset" : "系统进入异常处理并复位";
    case 0xe101: return english ? "The processor encountered a non-maskable interrupt and reset" : "处理器发生不可屏蔽中断并复位";
    case 0xe102: return english ? "The processor encountered a hard fault and reset" : "处理器发生硬故障并复位";
    case 0xe103: return english ? "The processor encountered a memory management fault and reset" : "处理器发生内存管理故障并复位";
    case 0xe104: return english ? "The processor encountered a bus fault and reset" : "处理器发生总线故障并复位";
    case 0xe105: return english ? "The processor encountered a usage fault and reset" : "处理器发生用法故障并复位";
    case 0xe201: return english ? "A FreeRTOS task stack overflowed and the system reset" : "FreeRTOS 任务栈溢出，系统已复位";
    case 0xe202: return english ? "FreeRTOS dynamic memory allocation failed and the system reset" : "FreeRTOS 动态内存分配失败，系统已复位";
    case 0xe203: return english ? "A system configuration assertion failed and the system reset" : "系统配置断言失败，系统已复位";
    case 0xe204: return watchdogTimeoutSummary(arg1, english);
  }

  switch (arg1 & 0xff) {
    case 1: return english ? "Compression motor self-check failed. Check motor power and communication" : "按压电机自检失败，请检查电机供电和通信连接";
    case 2: return english ? "Optical sensor self-check failed. Check sensor board power and communication" : "光耦传感器自检失败，请检查传感器板供电和通信连接";
    case 3: return english ? "LED board self-check failed. Check LED board power and communication" : "LED板自检失败，请检查LED板供电和通信连接";
    case 4: return english ? "Ventilation fan self-check failed. Check fan power and control connections" : "通气风扇自检失败，请检查风扇供电和控制连接";
    case 5: return english ? "Slave controller SPI communication self-check failed. Check slave controller power and the SPI connection" : "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接";
    default: return english ? "System hardware fault; the affected peripheral was not recorded" : "系统硬件故障，记录未包含具体外设归因";
  }
}

function storageFaultSummary(arg0: number, arg1: number, english: boolean): string {
  const online = ((arg0 >> 8) & 0x01) !== 0;
  const lfsError = (arg1 & 0x8000) !== 0 ? arg1 - 0x10000 : arg1;

  if (!online) return english ? "The log flash did not respond. Check its power and connection" : "日志 Flash 未响应，请检查芯片供电和连接";
  switch (lfsError) {
    case -84: return english ? "Log filesystem metadata is damaged. Persistence stopped and the existing data was preserved" : "日志文件系统元数据损坏，已停止持久化并保留现场数据";
    case -5: return english ? "Log flash read failed. Check the chip connection" : "日志 Flash 读取失败，请检查芯片连接";
    case -22: return english ? "Log filesystem configuration does not match. Persistence stopped" : "日志文件系统配置不匹配，已停止持久化";
    case -12: return english ? "Log filesystem initialization ran out of memory. Persistence stopped" : "日志文件系统初始化内存不足，已停止持久化";
    default: return english ? "Log filesystem mount failed. Persistence stopped and the existing data was preserved" : "日志文件系统挂载失败，已停止持久化并保留现场数据";
  }
}

function co2StateSummary(arg0: number, arg1: number, english: boolean): string {
  const online = (arg0 & 0xff) !== 0;
  const known = (arg0 & 0xff00) !== 0;
  if (arg1 !== 0) {
    const reason = co2ErrorReason(arg1, english);
    if (online) return english ? `CO₂ sensor is online, but communication data is abnormal: ${reason}` : `二氧化碳传感器在线，但通信数据异常：${reason}`;
    return english ? `CO₂ sensor is offline: ${reason}` : `二氧化碳传感器已离线：${reason}`;
  }
  if (!known) return english ? "CO₂ sensor state is not confirmed yet" : "二氧化碳传感器状态尚未确认";
  if (online) return english ? "CO₂ sensor is connected" : "二氧化碳传感器已连接";
  return english ? "CO₂ sensor is offline" : "二氧化碳传感器已离线";
}

function co2ErrorReason(code: number, english: boolean): string {
  const reasons: Record<number, [string, string]> = {
    0x0001: ["串口接收失败", "UART receive failed"],
    0x0002: ["串口发送失败", "UART transmit failed"],
    0x0004: ["串口帧接收超时", "UART frame receive timed out"],
    0x0008: ["连续 3 秒未收到完整有效数据", "no complete valid data was received for 3 seconds"],
    0x0201: ["通信缓冲区不足", "communication buffer is too small"],
    0x0202: ["数据帧长度异常", "frame length is invalid"],
    0x0203: ["数据帧校验失败", "frame checksum failed"],
    0x0204: ["参数编号异常", "parameter identifier is invalid"],
    0x0205: ["收到未知数据帧", "an unknown frame was received"],
  };
  return reasons[code]?.[english ? 1 : 0] ?? (english ? "unrecognized communication fault" : "未识别的通信异常");
}

function pressFaultSummary(first: number, second: number, third: number, fourth: number, english: boolean): string {
  if (first !== 0xff) {
    return english
      ? `Compression mechanism fault: target depth ${second} mm, actual depth ${third} mm`
      : `按压机构异常：目标深度 ${second} mm，实际深度 ${third} mm`;
  }
  switch (second) {
    case 1: return english ? "Start rejected: optical sensor fault; the motor did not start" : "启动被拒绝：光耦传感器故障，电机未启动";
    case 2: return english ? "Start rejected: optical sensor offline; the motor did not start" : "启动被拒绝：光耦传感器离线，电机未启动";
    case 12: return english ? "Start rejected: compression motor communication fault; the motor did not start" : "启动被拒绝：按压电机通信异常，电机未启动";
    case 13: return english ? `Start rejected: initial position is unsafe (${fourth} mm); the motor did not start` : `启动被拒绝：初始位置不安全（当前 ${fourth} mm），电机未启动`;
    default: return english ? "Start rejected; the motor did not start" : "启动被拒绝，电机未启动";
  }
}

function wirelessStateSummary(arg0: number, arg1: number, english: boolean): string {
  const transport = arg0 & 0xff;
  const target = (arg0 & 0xff00) !== 0;
  const actual = (arg1 & 0xff) !== 0;
  const connected = (arg1 & 0xff00) !== 0;
  const labels: Record<number, [string, string]> = {
    1: ["WiFi", "WiFi"],
    2: ["桌面蓝牙", "desktop Bluetooth"],
    3: ["PO50B血氧仪", "PO50B pulse oximeter"],
  };
  const label = labels[transport]?.[english ? 1 : 0] ?? (english ? "Wireless peripheral" : "无线外设");
  if (connected) return english ? `${label} connected` : `${label}已连接`;
  if (actual && transport === 3) return english ? `${label} is on and waiting for the oximeter` : `${label}已开启，正在等待血氧仪`;
  if (actual) return english ? `${label} is on and waiting for a connection` : `${label}已开启，等待连接`;
  if (target) return english ? `${label} is starting or recovering` : `${label}正在启动或恢复`;
  return english ? `${label} is off` : `${label}已关闭`;
}

function peripheralStateSummary(arg0: number, arg1: number, english: boolean): string {
  const id = arg0 & 0xff;
  const state = (arg0 >> 8) & 0xff;
  const labels: Record<number, [string, string]> = {
    1: ["实时时钟", "Real-time clock"], 2: ["日志 Flash", "Log flash"],
    3: ["操作屏", "Display"], 4: ["按压电机", "Compression motor"],
    5: ["通气风扇", "Ventilation fan"], 6: ["气道阀", "Airway valve"],
    7: ["A路光耦", "Optical channel A"], 8: ["B路光耦", "Optical channel B"],
    9: ["A路 LED 板", "LED board A"], 10: ["B路 LED 板", "LED board B"],
    11: ["电池电量计", "Battery gauge"], 12: ["从控板", "Slave controller"],
    13: ["二氧化碳传感器", "CO₂ sensor"], 14: ["WiFi", "WiFi"],
    15: ["桌面蓝牙", "Desktop Bluetooth"], 16: ["PO50B血氧仪", "PO50B pulse oximeter"],
    17: ["蜂鸣器", "Buzzer"], 18: ["有线手柄", "Wired handle"],
    19: ["开关机键", "Power key"], 20: ["模拟量监测", "Analog monitor"],
  };
  const states: Record<number, [string, string]> = {
    1: ["已初始化", " initialized"], 2: ["已上线", " online"], 3: ["已离线", " offline"],
    4: ["已开启", " enabled"], 5: ["已关闭", " disabled"], 6: ["已连接", " connected"],
    7: ["已断开", " disconnected"], 8: ["正在工作", " active"], 9: ["已空闲", " idle"],
    10: ["发生故障", " fault"], 11: ["已恢复", " recovered"],
  };
  const peripheral = labels[id]?.[english ? 1 : 0] ?? (english ? "Peripheral" : "外设");
  const stateText = states[state]?.[english ? 1 : 0] ?? (english ? " state invalid" : "状态异常");
  if (state === 10 && arg1 !== 0) return english ? `${peripheral}${stateText}; reason ${arg1}` : `${peripheral}${stateText}，原因 ${arg1}`;
  return `${peripheral}${stateText}`;
}

function opticalAlarmLiveValid(arg0: number, detail: number): boolean {
  const id = arg0 & 0xff, reason = arg0 >>> 8, mask = detail & 3, measured = detail >>> 2;
  if (id < 1 || id > 3 || reason > 7) return false;
  switch (reason) {
    case 0: return detail === 0;
    case 1: return mask === (id === 1 ? 3 : id === 2 ? 1 : 2);
    case 2: return id === 1 && (detail & 0xff) <= 72 && (detail >>> 8) <= 72 && Math.abs((detail & 0xff) - (detail >>> 8)) > 2;
    case 3: case 4: case 5: return id === 1 && mask !== 0 && measured >= 5 && measured <= 255;
    case 6: return id === 1 && mask !== 0 && measured >= 10 && measured <= 255;
    case 7: return id === 1 && mask === 3 && measured >= 5 && measured <= 255;
    default: return false;
  }
}
function opticalAlarmLiveSummary(arg0: number, detail: number, english = false): string {
  if (!opticalAlarmLiveValid(arg0, detail)) return english ? "Optical alarm cause data is invalid" : "光耦报警原因数据无效";
  const reason = arg0 >>> 8, mask = detail & 3, measured = detail >>> 2;
  const channel = english ? (mask === 1 ? "Channel A" : mask === 2 ? "Channel B" : "Channels A/B") : (mask === 1 ? "A路" : mask === 2 ? "B路" : "A/B路");
  const prefix = english ? ((arg0 & 0xff) === 1 ? "Optical fault" : "Optical warning") : ((arg0 & 0xff) === 1 ? "光耦故障" : "光耦警告");
  if (reason === 0) return english ? `${prefix}: triggered; diagnostic snapshot was not retained` : `${prefix}：报警已触发，触发诊断未保留`;
  if (reason === 1) {
    if (!measured) return english ? `${prefix}: ${channel} offline; receive timeout threshold 20 ms` : `${prefix}：${channel}通信离线，接收超时门限20 ms`;
    return english ? `${prefix}: ${channel} offline; no validated data frame for ${measured === 16383 ? "at least " : ""}${measured} ms (threshold 20 ms)` : `${prefix}：${channel}通信离线，${measured === 16383 ? "至少" : "已"}${measured} ms未收到通过校验的数据帧（门限20 ms）`;
  }
  if (reason === 2) {
    const a = detail & 0xff, b = detail >>> 8, diff = Math.abs(a - b);
    return english ? `${prefix}: A=${a} mm, B=${b} mm, difference ${diff} mm exceeds 2 mm` : `${prefix}：A=${a} mm，B=${b} mm，偏差${diff} mm，超过2 mm`;
  }
  const zh: Record<number, string> = {3: "位型错误", 4: "有效状态深度超出0～72 mm", 5: "未知或组合采样状态", 6: "无有效遮挡", 7: "多种采样异常"};
  const en: Record<number, string> = {3: "invalid obstruction pattern", 4: "valid-status depth outside 0–72 mm", 5: "unknown or combined sample status", 6: "no valid obstruction", 7: "multiple sample anomalies"};
  const limit = reason === 6 ? 10 : 5;
  return english ? `${prefix}: ${channel}, ${en[reason]}, ${measured} consecutive checks (threshold ${limit})` : `${prefix}：${channel}${zh[reason]}，连续${measured}次检查（门限${limit}次）`;
}

function eventSummary(code: number, arg0: number, arg1: number, locale: Locale): string {
  const english = locale === "en";
  const first = arg0 & 0xff;
  const second = (arg0 >> 8) & 0xff;
  const third = arg1 & 0xff;
  const fourth = (arg1 >> 8) & 0xff;

  switch (code) {
    case 0x0110: return english ? "Compression fault" : "按压异常";
    case 0x0306: return english ? "Battery communication fault" : "电池通信异常";
    case 0x0405: return english ? "Ventilation fault" : "通气异常";
    case 0x060b: return (arg0 & 0xff) <= 3 ? opticalAlarmLiveSummary(arg0, arg1, english) : activeAlarmName(arg0, english);
    case 0x0708: return english ? "Handle power control failed" : "手柄供电控制失败";
    case 0x0709: return english ? "Handle power control restored" : "手柄供电控制恢复";
    case 0x070a: return english ? "Handle communication restored" : "手柄通信恢复";
    case 0x010c: case 0x010d: case 0x010e: return opticalAlarmLiveSummary(arg0, arg1, english);
    case 0x010f: return english ? "Motor fault" : "电机故障";
    case 0x0304: return english ? "Low battery warning" : "低电量警告";
    case 0x0305: return english ? "Battery depleted" : "电池耗尽";
    case 0x0404: return english ? "EtCO₂ module disconnected" : "呼末 CO₂ 模组未连接";
    case 0x0503: return english ? "Wireless connection failed" : "无线连接失败";

    case 0x0101: return pressFaultSummary(first, second, third, fourth, english);
    case 0x0102: return english ? `Invalid compression parameters: target depth ${second} mm, actual depth ${third} mm` : `按压参数异常：目标深度 ${second} mm，实际深度 ${third} mm`;
    case 0x0103: return english ? `Compression depth changed from ${second} mm to ${third} mm` : `按压深度已由 ${second} mm 调整为 ${third} mm`;
    case 0x0104: return english ? `Compression cycle: target ${first} mm, actual ${second} mm; target rate ${third} bpm, actual ${fourth} bpm` : `本次按压：目标 ${first} mm，实际 ${second} mm；目标频率 ${third} bpm，实际 ${fourth} bpm`;
    case 0x0105: return english ? "Operating mode changed" : "工作模式已切换";
    case 0x0106: return english ? "Compression-ventilation coordination state changed" : "按压与通气的联动状态发生变化";
    case 0x0107: return english ? "Compression stopped" : "按压已停止";
    case 0x0108: return english ? "Optical sensor communication restored" : "光耦传感器通信已恢复";
    case 0x0109: return english ? "Compression homing state changed" : "按压归位状态发生变化";
    case 0x010a:
      if (arg1 > 0) return english ? `Invalid motor response (${arg1} bytes)` : `电机回包无法解析，收到 ${arg1} 字节`;
      return english ? "See the stored device log for communication details" : "实时记录未包含通信明细，请查看设备历史日志";
    case 0x010b: return english ? "Optical sensor data is abnormal. Check each channel" : "光耦传感器数据异常，请检查各通道状态";
    case 0x0201: return english ? "Ventilation mechanism reported a fault. Check the fan, valve, and connections" : "通气机构报告故障，请检查风扇、阀门和连接";
    case 0x0202: return english ? `Ventilation settings updated: tidal volume ${arg0} mL` : `通气设置已更新，设定潮气量 ${arg0} mL`;
    case 0x0204: return english ? "Airway positioning incomplete. Retrying" : "气道定位未完成，设备正在重试";
    case 0x0203: return english ? `Ventilation output: set ${arg0} mL, estimated output ${arg1} mL` : `通气输出：设定 ${arg0} mL，估算输出 ${arg1} mL`;
    case 0x0301: return english ? `Battery ${first} remaining charge: ${second}%` : `${first}号电池剩余电量 ${second}%`;
    case 0x0302: return english ? `Battery ${first} connection state changed; remaining charge ${second}%` : `${first}号电池连接状态发生变化，剩余电量 ${second}%`;
    case 0x0303: return english ? `Battery ${first} charging state changed; remaining charge ${second}%` : `${first}号电池充电状态发生变化，剩余电量 ${second}%`;
    case 0x0401: return english ? "CO₂ sensor reported a fault" : "二氧化碳传感器报告故障";
    case 0x0402: return english ? "New CO₂ monitoring data received" : "EtCO₂ 监测收到新数据";
    case 0x0403: return co2StateSummary(arg0, arg1, english);
    case 0x0501: return wirelessStateSummary(arg0, arg1, english);
    case 0x0502: {
      const targetMask = arg0 & 0xff;
      const failures = (arg0 >> 8) & 0xff;
      const targets = [
        [0x01, "Wi-Fi"],
        [0x02, english ? "desktop Bluetooth" : "桌面蓝牙"],
        [0x04, english ? "PO50B" : "PO50B"],
      ].filter(([mask]) => (targetMask & Number(mask)) !== 0).map(([, label]) => label);
      const targetText = targets.length > 0
        ? targets.join(english ? ", " : "、")
        : (english ? "Shared wireless module" : "共享无线模组");
      return english
        ? `${targetText} failed to start ${failures} consecutive times. The device powered it off and stopped automatic retries`
        : `${targetText}连续 ${failures} 次启动失败，设备已断电并停止自动重试`;
    }
    case 0x0601:
      if (arg0 > 0) return english ? `System initialization completed in ${arg0} ms` : `系统初始化完成，用时 ${arg0} ms`;
      return english ? "System initialization completed" : "系统初始化已完成";
    case 0x0602: return english ? "Device powered on" : "设备已开机";
    case 0x0603: return systemHardwareFaultSummary(arg0, arg1, english);
    case 0x0604:
      if (arg1 > 0) return english ? `Master-slave communication established; self-check completed in ${arg1} ms` : `主控与从控通信已建立，自检用时 ${arg1} ms`;
      return english ? "Master-slave communication established" : "主控与从控通信已建立";
    case 0x0605: return english ? "System error: master-slave SPI communication fault. Check the connection" : "系统错误：主从 SPI 通信异常，请检查连接";
    case 0x0606: return english ? "The operator performed a device action" : "操作员执行了一项设备操作";
    case 0x0607: return storageFaultSummary(arg0, arg1, english);
    case 0x0608: return english ? "Operator interface action failed. Retry or check the display connection" : "操作界面执行失败，请重试或检查屏幕连接";
    case 0x0609:
      if (arg0 === 2) return english ? "Safe shutdown was cancelled because logs could not be saved; the device continues running" : "安全关机因日志保存失败而取消，设备继续运行";
      return english ? "Safe shutdown confirmed; saving logs and turning peripherals off" : "设备已确认安全关机，正在保存日志并关闭外设";
    case 0x060a: return peripheralStateSummary(arg0, arg1, english);
    case 0x0701:
      if (first === 0) return english ? "Wired handle disconnected" : "手柄已拔出";
      return english ? "Wired handle connected" : "手柄已接入";
    case 0x0702:
      if (first === 0) return english ? "Wired handle power turned off" : "手柄电源已关闭";
      return english ? "Wired handle power turned on" : "手柄电源已开启";
    case 0x0703: return english ? `Wired handle settings updated: rate ${arg1} bpm` : `手柄已更新设置，频率 ${arg1} bpm`;
    case 0x0704: return english ? "Wired handle start command received" : "已收到手柄启动操作";
    case 0x0705: return english ? "Wired handle stop command received" : "已收到手柄停止操作";
    case 0x0706: return english ? "Wired handle shutdown command received" : "已收到手柄关机操作";
    case 0x0707: return english ? "Wired handle communication fault. Check the connection" : "手柄通信异常，请检查连接";
    default: throw new Error(`Unsupported CPR log event code ${code}`);
  }
}

export function describeCprLog(code: number, arg0: number, arg1: number, locale: Locale): CprLogDescription {
  return {
    module: moduleLabel(code, locale),
    event: eventLabel(code, arg0, arg1, locale),
    summary: eventSummary(code, arg0, arg1, locale),
  };
}

export function localizeCprLog(log: MachineLog, locale: Locale): MachineLog {
  if (log.source === "stored" || log.history) return log;
  if (!log.deviceEvent) return log;
  if (!supportedCprLogCodes.has(log.deviceEvent.code)) return log;
  return {
    ...log,
    ...describeCprLog(log.deviceEvent.code, log.deviceEvent.arg0, log.deviceEvent.arg1, locale),
  };
}
