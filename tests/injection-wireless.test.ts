import { describe, expect, test } from "bun:test";
import { decodeInjectionLogFrame, injectionBatteryPercent, emptyInjectionState, type InjectionLive } from "../src/lib/injection-protocol";
const frame = (channel = 0, alarm = 14) => ({ profileId: 3, opcode: 0x30, payload: [alarm >= 9 ? 2 : 1, 1, (channel * 32 + alarm), 3, 0, 0, 0, 0] });
describe("injection wireless events and 3S battery", () => {
  test("preserves channel identity and alarm priority", () => {
    for (let channel = 0; channel < 3; channel++) {
      const log = decodeInjectionLogFrame(frame(channel), "test");
      expect(log?.eventName).toBe(`通道 ${String.fromCharCode(65 + channel)}：下游管路堵塞`);
      expect(log?.code).toBe(0x300 + channel * 32 + 14);
      expect(log?.alarmLifecycle).toBe("transient");
    }
    expect(decodeInjectionLogFrame(frame(0, 8), "test")?.level).toBe("WARN");
  });
  test("rejects malformed, reserved, wrong-profile and incorrect severity events", () => {
    for (const f of [frame(3), frame(0, 0), frame(0, 30), { ...frame(), profileId: 2 }, { ...frame(), payload: [1, 1, 14, 3, 0, 0, 0, 0] }, { ...frame(), payload: [2, 1, 14, 3, 1, 0, 0, 0] }, { ...frame(), payload: [2] }])
      expect(decodeInjectionLogFrame(f, "test")).toBeNull();
  });
  test("uses the infusion curve regardless of charging and retains unknown readings", () => {
    const state = emptyInjectionState();
    expect(injectionBatteryPercent(state)).toBeNull();
    for (const [mv, percent] of [[0, null], [65535, null], [9700, 0], [11100, 20], [11550, 50], [12000, 80], [12600, 100], [13000, 100]] as const)
      for (const chargeState of [0, 1, 2]) {
        state.status = { state: 0, channelCount: 3, runtimeSeconds: 0, batteryMv: mv, faultCode: 0, chargeState };
        expect(injectionBatteryPercent(state)).toBe(percent);
      }
  });
});

import { injectionPumpModule as device } from "../src/lib/device-modules/injection-pump-state";
import { selectActiveAlarms, type AlarmEntry } from "../src/lib/components/alarm-aggregation";
function createAlarmState() {
  const state = emptyInjectionState();
  state.status = { state: 0, channelCount: 3, runtimeSeconds: 0, batteryMv: 12000, faultCode: 0, chargeState: 0 };
  const live = (alarm: number): InjectionLive => ({
    connected: true, installed: true, activated: true, mode: 0, state: 1, special: 0, alarm,
    rate: 100, vtbi: 40, infused: 10, remaining: 1800, pressure: null, pressureLimit: null,
    syringeSize: 50, doseUnit: null, concentrationUnit: null,
  });
  state.channels[0]!.live = live(14);
  state.channels[1]!.live = live(14);
  return state;
}
test("events survive telemetry updates and active channel alarms suppress duplicate reminders", () => {
  const state = createAlarmState();
  const log = decodeInjectionLogFrame(frame(1), "test")!;
  let update = device.reduce(state, { type: "log", payload: log, receivedAt: new Date(1000) });
  update = device.reduce(update.state, { type: "injection", payload: { kind: "status", status: state.status! }, receivedAt: new Date(2000) });
  expect(device.logs(update.state)).toHaveLength(1);
  const snapshot = device.alarms!(update.state, "zh-CN");
  expect(snapshot.currentAlarms).toHaveLength(2);
  const entry = (alarm: NonNullable<typeof snapshot.currentAlarm>): AlarmEntry => ({ key: alarm.id, profileId: 3, sourceId: "test", deviceName: "test", alarm, lifecycle: alarm.alarmLifecycle! });
  const selection = selectActiveAlarms(snapshot.currentAlarms!.map(entry), snapshot.logs.map(entry));
  expect(selection.activeAlarms).toHaveLength(2);
  expect(selection.shadowedEventKeys).toHaveLength(1);
  expect(update.summary.batteryPercent).toBe(80);
});
