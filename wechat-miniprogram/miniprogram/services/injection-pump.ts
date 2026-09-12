import { injectionAlarmName, type InjectionState } from "../protocol/injection-protocol";
import { AlarmLifecycle, type MachineLog } from "./types";
export function createInjectionCurrentAlarm(state: InjectionState | null | undefined, lastSync: string): MachineLog | null {
  const channel = state?.channels.findIndex((item) => (item.live?.alarm ?? 0) !== 0) ?? -1;
  if (channel < 0 || !state) return null;
  const id = state.channels[channel].live!.alarm;
  const event = `通道 ${String.fromCharCode(65 + channel)}：${injectionAlarmName(id)}`;
  return { id: `injection-current-${channel}-${id}`, date: new Date().toLocaleDateString("zh-CN"), time: lastSync,
    level: id >= 9 ? "ERROR" : "WARN", module: "注射泵", event, summary: event, integrity: "需复核", source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active, deviceEvent: { code: 0x0300 + channel * 32 + id, arg0: 0, arg1: 0 } };
}
