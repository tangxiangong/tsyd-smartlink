import { injectionAlarmName, injectionCurrentAlarmSummary, type InjectionState } from "../protocol/injection-protocol";
import { AlarmLifecycle, type MachineLog } from "./types";
export function createInjectionCurrentAlarms(state: InjectionState | null | undefined, lastSync: string): MachineLog[] {
  return state?.channels.flatMap((channel, index): MachineLog[] => {
    const id = channel.live?.alarm ?? 0;
    if (!channel.live?.connected || !id) return [];
    const event = `通道 ${String.fromCharCode(65 + index)}：${injectionAlarmName(id)}`;
    return [{ id: `injection-current-${index}-${id}`, date: new Date().toLocaleDateString("zh-CN"), time: lastSync,
      level: id >= 9 ? "ERROR" : "WARN", module: "注射泵", event, summary: injectionCurrentAlarmSummary(event, channel.live), integrity: "需复核", source: "realtime",
      alarmLifecycle: AlarmLifecycle.Active, deviceEvent: { code: 0x0300 + index * 32 + id, arg0: 0, arg1: 0 } }];
  }) ?? [];
}
export function createInjectionCurrentAlarm(state: InjectionState | null | undefined, lastSync: string): MachineLog | null {
  const alarms = createInjectionCurrentAlarms(state, lastSync);
  return alarms.find((alarm) => alarm.level === "ERROR") ?? alarms[0] ?? null;
}
