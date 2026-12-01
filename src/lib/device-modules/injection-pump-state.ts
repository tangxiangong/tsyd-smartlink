import type { DeviceModule, DeviceModuleUpdate } from "../device-kernel/types";
import { AlarmLifecycle, type MachineLog } from "../types";
import { injectionBatteryPercent, emptyInjectionState, reduceInjection, injectionAlarmName, injectionCurrentAlarmSummary, type InjectionState } from "../injection-protocol";

function activeChannelAlarm(state: InjectionState, index: number): number {
  const live = state.channels[index]?.live;
  if (live) return live.connected ? live.alarm : 0;
  // STATUS reports a channel and its current alarm before individual live pages arrive.
  const code = state.status?.faultCode ?? 0;
  return (code >>> 8) === index + 1 ? code & 0xff : 0;
}

function update(state: InjectionState): DeviceModuleUpdate {
  const run = state.status?.state;
  return { state, summary: { runState: run === 1 ? "running" : run === 2 ? "paused" : run === 0 ? "idle" : "unknown", batteryPercent: injectionBatteryPercent(state), alarmCount: state.channels.filter((_, index) => activeChannelAlarm(state, index) !== 0).length, lastSync: state.lastSync } };
}
function alarms(state: InjectionState, english: boolean): MachineLog[] {
  return state.channels.flatMap((_, index) => {
    const id = activeChannelAlarm(state, index);
    if (!id) return [];
    const event = `${String.fromCharCode(65 + index)} · ${injectionAlarmName(id, english)}`;
    return [{ id: `injection-${index}-${id}`, date: new Date().toLocaleDateString(), time: state.lastSync, level: id >= 9 ? "ERROR" as const : "WARN" as const, module: english ? "Syringe pump" : "注射泵", event, summary: injectionCurrentAlarmSummary(event, state.channels[index]?.live, english), integrity: "需复核" as const, source: "realtime" as const, alarmLifecycle: AlarmLifecycle.Active, deviceEvent: { code: 0x0300 + index * 32 + id, arg0: 0, arg1: 0 } }];
  });
}
export const injectionPumpModule: DeviceModule = {
  id: "tsyd-injection-pump",
  matches: (profile) => profile.profileId === 3,
  displayName: (_profile, locale) => locale === "zh-CN" ? "微量注射泵" : "Syringe Pump",
  createInitialState: () => update(emptyInjectionState()),
  reduce: (raw, event) => {
    const state = raw as InjectionState & { logs?: MachineLog[] };
    if (event.type === "log") {
      const log = event.payload;
      return update({ ...state, logs: [{ id: `injection-log-${event.receivedAt.getTime()}-${log.code}`,
        date: event.receivedAt.toLocaleDateString("zh-CN"), time: event.receivedAt.toLocaleTimeString("zh-CN"),
        level: log.level, module: log.module, event: log.eventName, summary: log.summary,
        integrity: "需复核", source: "realtime", alarmLifecycle: log.alarmLifecycle,
        deviceEvent: { code: log.code, arg0: log.arg0, arg1: log.arg1 } }, ...(state.logs ?? [])].slice(0, 200) } as InjectionState & { logs: MachineLog[] });
    }
    return update(event.type === "injection" ? reduceInjection(state, event.payload, event.receivedAt.getTime()) : state);
  },
  logs: (state) => (state as InjectionState & { logs?: MachineLog[] }).logs ?? [],
  alarms: (state, locale) => { const active = alarms(state as InjectionState, locale !== "zh-CN"); return { logs: (state as InjectionState & { logs?: MachineLog[] }).logs ?? [], currentAlarms: active, currentAlarm: active.find((alarm) => alarm.level === "ERROR") ?? active[0] ?? null }; },
};
