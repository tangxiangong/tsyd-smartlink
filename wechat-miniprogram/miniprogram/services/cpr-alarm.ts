import { AlarmLifecycle, type MachineLog } from "./types";

const CPR_ACTIVE_FAULT_NAMES: Record<number, string> = {
  0x0110: "按压异常",
  0x0405: "通气异常",
  0x0306: "电池通信异常",
  0x0605: "系统错误：主从 SPI 通信异常",
  0x010c: "位置传感器异常",
  0x010d: "位置传感器 A 异常",
  0x010e: "位置传感器 B 异常",
  0x010f: "电机故障",
  0x0304: "低电量警告",
  0x0305: "电池耗尽",
  0x0404: "呼末 CO₂ 模组未连接",
  0x0503: "无线连接失败",

  0x0101: "按压硬件故障",
  0x0601: "从控通信离线",
};

export function createCprCurrentAlarm(
  faultCode: number,
  lastSync: string,
  receivedAt = new Date(),
): MachineLog | null {
  if (faultCode === 0) return null;
  const event = cprAlarmName(faultCode);
  return {
    id: `cpr-current-alarm-${faultCode}`,
    date: receivedAt.toLocaleDateString("zh-CN"),
    time: lastSync,
    level: cprAlarmLevel(faultCode),
    module: "心肺复苏机",
    event,
    summary: event,
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: faultCode, arg0: 0, arg1: 0 },
  };
}

export function cprAlarmName(code: number): string {
  return CPR_ACTIVE_FAULT_NAMES[code] ?? "设备状态数据异常";
}
/** These alarms are current only while the device STATUS reports them. */
export function isCprStatusAlarm(code: number): boolean {
  return Object.prototype.hasOwnProperty.call(CPR_ACTIVE_FAULT_NAMES, code);
}

export function cprAlarmLevel(code: number): "WARN" | "ERROR" {
  return [0x0306, 0x010d, 0x010e, 0x0304, 0x0404, 0x0503].includes(code) ? "WARN" : "ERROR";
}
