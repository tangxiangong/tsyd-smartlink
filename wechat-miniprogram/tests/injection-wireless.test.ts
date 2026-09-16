import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { decodeInjectionLogFrame, injectionBatteryPercent, emptyInjectionState, type InjectionLive } from "../miniprogram/protocol/injection-protocol";
const frame = (channel = 0, alarm = 14) => ({ profileId: 3, opcode: 0x30, payload: [alarm >= 9 ? 2 : 1, 1, (channel * 32 + alarm), 3, 0, 0, 0, 0] });
describe("injection wireless events and 3S battery", () => {
  test("preserves channel identity and alarm priority", () => {
    for (let channel = 0; channel < 3; channel++) {
      const log = decodeInjectionLogFrame(frame(channel), "test");
      assert.equal(log?.eventName, `通道 ${String.fromCharCode(65 + channel)}：下游管路堵塞`);
      assert.equal(log?.code, 0x300 + channel * 32 + 14);
      assert.equal(log?.alarmLifecycle, "transient");
    }
    assert.equal(decodeInjectionLogFrame(frame(0, 8), "test")?.level, "WARN");
  });
  test("rejects malformed, reserved, wrong-profile and incorrect severity events", () => {
    for (const f of [frame(3), frame(0, 0), frame(0, 30), { ...frame(), profileId: 2 }, { ...frame(), payload: [1, 1, 14, 3, 0, 0, 0, 0] }, { ...frame(), payload: [2, 1, 14, 3, 1, 0, 0, 0] }, { ...frame(), payload: [2] }])
      assert.equal(decodeInjectionLogFrame(f, "test"), null);
  });
  test("uses the infusion curve regardless of charging and retains unknown readings", () => {
    const state = emptyInjectionState();
    assert.equal(injectionBatteryPercent(state), null);
    for (const [mv, percent] of [[0, null], [65535, null], [9700, 0], [11100, 20], [11550, 50], [12000, 80], [12600, 100], [13000, 100]] as const)
      for (const chargeState of [0, 1, 2]) {
        state.status = { state: 0, channelCount: 3, runtimeSeconds: 0, batteryMv: mv, faultCode: 0, chargeState };
        assert.equal(injectionBatteryPercent(state), percent);
      }
  });
});

import { createInjectionCurrentAlarms } from "../miniprogram/services/injection-pump";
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
test("active alarms retain distinct channel codes matching pushed events", () => {
  const state = createAlarmState();
  const alarms = createInjectionCurrentAlarms(state, "12:00:00");
  assert.deepEqual(alarms.map((alarm) => alarm.deviceEvent?.code), [0x30e, 0x32e]);
  assert.equal(alarms[1].deviceEvent?.code, decodeInjectionLogFrame(frame(1), "test")?.code);
});
