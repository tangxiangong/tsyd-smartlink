import { AlarmLifecycle, type MachineLog } from "./types";

const CPR_ACTIVE_FAULT_NAMES: Record<number, string> = {
  0x0101: "按压硬件故障",
  0x0601: "从控通信离线",
};

export function createCprCurrentAlarm(
  faultCode: number,
  lastSync: string,
  receivedAt = new Date(),
): MachineLog | null {
  if (faultCode === 0) return null;
  const event = CPR_ACTIVE_FAULT_NAMES[faultCode] ?? "设备故障";
  return {
    id: `cpr-current-alarm-${faultCode}`,
    date: receivedAt.toLocaleDateString("zh-CN"),
    time: lastSync,
    level: "ERROR",
    module: "心肺复苏机",
    event,
    summary: `当前设备报警：${event}`,
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: faultCode, arg0: 0, arg1: 0 },
  };
}
