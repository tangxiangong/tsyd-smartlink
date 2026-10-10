import assert from "node:assert/strict";
import test from "node:test";
import {
  appendInfusionTextChunk,
  decodeInfusionFrame,
  decodeInfusionLogFrame,
  infusionAlarmLevel,
  infusionAlarmName,
  INFUSION_PROFILE_ID,
} from "../miniprogram/protocol/infusion-protocol";
import { AlarmLifecycle } from "../miniprogram/services/types";

test("infusion profile decodes the same live vector as desktop", () => {
  const payload = new Uint8Array(32);
  payload.set([1, 0, 7, 7 | (20 << 3), 1, 0, 20, 0]);
  const view = new DataView(payload.buffer);
  view.setUint32(8, 6025, true);
  view.setUint32(12, 5000, true);
  view.setUint32(16, 368, true);
  view.setUint32(20, 27_738, true);
  view.setUint16(24, 120, true);
  view.setUint16(26, 500, true);
  view.setUint16(28, 370, true);
  view.setUint16(30, 368, true);
  const patch = decodeInfusionFrame({ profileId: INFUSION_PROFILE_ID, opcode: 0x20, seq: 1, payload });
  assert.ok(patch);
  assert.equal(patch.generation, 7);
  assert.equal(patch.runState, "idle");
  assert.equal(patch.mode, "volume");
  assert.equal(patch.specialState, null);
  assert.equal(patch.faultCode, 20);
  assert.equal(patch.flowRateMlPerHour, 60.25);
  assert.equal(patch.pressureKpa, 12);
  assert.equal(patch.heaterSetTemperatureC, 37);
  assert.equal(patch.heaterCurrentTemperatureC, 36.8);
});

test("infusion decodes the existing firmware's 37 °C setting and disconnected sensor vector", () => {
  const payload = Uint8Array.of(
    1, 0, 7, 7, 1, 0, 20, 0,
    0x89, 0x17, 0, 0, 0x88, 0x13, 0, 0,
    0x70, 1, 0, 0, 0x5a, 0x6c, 0, 0,
    0x78, 0, 0xf4, 1, 0x74, 0x0e, 0xd4, 0xfe,
  );
  const patch = decodeInfusionFrame({ profileId: INFUSION_PROFILE_ID, opcode: 0x20, seq: 1, payload });
  assert.ok(patch);
  assert.equal(patch.heaterSetTemperatureC, 37);
  assert.equal(patch.heaterCurrentTemperatureC, null);
  assert.equal(patch.flowRateMlPerHour, 60.25);
  assert.equal(patch.pressureKpa, 12);
  assert.equal(patch.remainingTimeSeconds, 27_738);
});

test("infusion validates canonical and existing-firmware heater settings", () => {
  for (const [raw, expected] of [
    [300, 30], [370, 37], [470, 47],
    [3000, 30], [3700, 37], [4700, 47],
    [0, null], [299, null], [471, null], [3001, null], [4701, null], [0xffff, null],
  ] as const) {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, 2, 1, 0]);
    new DataView(payload.buffer).setUint16(28, raw, true);
    const patch = decodeInfusionFrame({ profileId: INFUSION_PROFILE_ID, opcode: 0x20, seq: 1, payload });
    assert.ok(patch);
    assert.equal(patch.heaterSetTemperatureC, expected, `setting raw ${raw}`);
    assert.equal(patch.heaterCurrentTemperatureC, null);
  }
});

test("infusion validates signed heater readings and rejects disconnected or invalid sensors", () => {
  for (const [raw, expected] of [
    [0, 0], [368, 36.8], [999, 99.9], [0xff38, -20], [0xffff, -0.1],
    [0xfed4, null], [0xff37, null], [1000, null], [0x7fff, null], [0x8000, null],
  ] as const) {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, 4, 1, 0]);
    new DataView(payload.buffer).setUint16(30, raw, true);
    const patch = decodeInfusionFrame({ profileId: INFUSION_PROFILE_ID, opcode: 0x20, seq: 1, payload });
    assert.ok(patch);
    assert.equal(patch.heaterSetTemperatureC, null);
    assert.equal(patch.heaterCurrentTemperatureC, expected, `sensor raw ${raw}`);
  }
});

test("infusion respects independent temperature validity flags", () => {
  for (const flags of [0, 2, 4, 6]) {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, flags, 1, 0]);
    const view = new DataView(payload.buffer);
    view.setUint16(28, 3700, true);
    view.setUint16(30, 368, true);
    const patch = decodeInfusionFrame({ profileId: INFUSION_PROFILE_ID, opcode: 0x20, seq: 1, payload });
    assert.ok(patch);
    assert.equal(patch.heaterSetTemperatureC, flags & 2 ? 37 : null);
    assert.equal(patch.heaterCurrentTemperatureC, flags & 4 ? 36.8 : null);
  }
});

test("infusion protocol keeps activity state independent from active alarms", () => {
  assert.deepEqual(decodeInfusionFrame({
    profileId: 2,
    opcode: 0x04,
    seq: 1,
    payload: Uint8Array.of(0, 4, 0, 0, 0, 0, 0xe0, 0x2e, 20, 0, 0),
  }), {
    runState: "idle",
    mode: "program",
    runtimeSeconds: 0,
    batteryPercent: 80,
    faultCode: 20,
    chargeState: "notCharging",
  });
  assert.equal(decodeInfusionFrame({
    profileId: 2,
    opcode: 0x04,
    seq: 1,
    payload: Uint8Array.of(3, 0, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 0),
  }), null);

  const activeWithoutFaultState = new Uint8Array(32);
  activeWithoutFaultState.set([1, 0, 1, 20 << 3, 1, 0]);
  assert.deepEqual(decodeInfusionFrame({
    profileId: 2,
    opcode: 0x20,
    seq: 1,
    payload: activeWithoutFaultState,
  }), {
    generation: 1,
    runState: "idle",
    mode: "volume",
    specialState: null,
    faultCode: 20,
    dropFactorDropsPerMl: 0,
    flowRateMlPerHour: 0,
    presetVolumeMl: 0,
    accumulatedVolumeMl: 0,
    remainingTimeSeconds: 0,
    pressureKpa: null,
    pressureScaleMaxKpa: 0,
    heaterSetTemperatureC: null,
    heaterCurrentTemperatureC: null,
  });
});

test("infusion realtime logs accept only readable WARN/ERROR alarms", () => {
  const infoAction = Uint8Array.of(0, 1, 4, 1, 0, 0, 0, 0);
  assert.equal(decodeInfusionLogFrame({ profileId: 2, opcode: 0x30, seq: 0x80, payload: infoAction }, "wifi:pump"), null);
  const payload = Uint8Array.of(1, 1, 19, 2, 0, 0, 0, 0);
  const log = decodeInfusionLogFrame({ profileId: 2, opcode: 0x30, seq: 0x81, payload }, "wifi:pump");
  assert.ok(log);
  assert.equal(log.level, "WARN");
  assert.equal(log.module, "输液泵");
  assert.equal(log.eventName, "交流电源断开");
  assert.equal(log.code, 0x0213);
  assert.equal(log.alarmLifecycle, AlarmLifecycle.Transient);

  const sensorAlarms = [
    [9, "上气泡传感器故障"],
    [10, "上压力传感器故障"],
    [15, "下气泡传感器故障"],
    [16, "下压力传感器故障"],
  ] as const;
  sensorAlarms.forEach(([alarmId, eventName]) => {
    assert.equal(infusionAlarmName(alarmId), eventName);
    assert.equal(infusionAlarmLevel(alarmId), "ERROR");
    const sensorLog = decodeInfusionLogFrame({
      profileId: 2,
      opcode: 0x30,
      seq: 0x81,
      payload: Uint8Array.of(2, 1, alarmId, 2, 0, 0, 0, 0),
    }, "wifi:pump");
    assert.ok(sensorLog);
    assert.equal(sensorLog.eventName, eventName);
    assert.equal(sensorLog.code, 0x0200 + alarmId);
  });
});

test("infusion status and mode details include ownership fields", () => {
  assert.equal(decodeInfusionFrame({
    profileId: 2,
    opcode: 0x04,
    seq: 1,
    payload: Uint8Array.of(3, 0, 0, 0, 0, 0, 0xe0, 0x2e, 20, 0, 0),
  }), null);
  const status = decodeInfusionFrame({
    profileId: 2,
    opcode: 0x04,
    seq: 1,
    payload: Uint8Array.of(0, 1, 42, 0, 0, 0, 0xe0, 0x2e, 12, 0, 1),
  });
  assert.deepEqual(status, {
    runState: "idle",
    mode: "volume",
    runtimeSeconds: 42,
    batteryPercent: 80,
    faultCode: 12,
    chargeState: "charging",
  });

  const details = new Uint8Array(28);
  details.set([1, 1, 7, 0]);
  details[14] = 2;
  details[15] = 8;
  assert.deepEqual(
    decodeInfusionFrame({ profileId: 2, opcode: 0x20, seq: 2, payload: details }),
    {
      generation: 7,
      drugConcentrationMgPerMl: 0,
      doseRateMicrogramsPerKgMinute: 0,
      weightKg: 0,
      currentStage: 2,
      configuredStages: 8,
      stageDelaySeconds: 0,
      totalInfusionTimeSeconds: 0,
      infusedTimeSeconds: 0,
    },
  );
});

test("infusion optional values preserve protocol invalid markers", () => {
  const details = new Uint8Array(28).fill(0xff);
  details.set([1, 1, 7, 0]);
  details[14] = 0;
  details[15] = 0;
  assert.deepEqual(
    decodeInfusionFrame({ profileId: 2, opcode: 0x20, seq: 2, payload: details }),
    {
      generation: 7,
      drugConcentrationMgPerMl: null,
      doseRateMicrogramsPerKgMinute: null,
      weightKg: null,
      currentStage: 0,
      configuredStages: 0,
      stageDelaySeconds: null,
      totalInfusionTimeSeconds: null,
      infusedTimeSeconds: null,
    },
  );
});

test("infusion mode details reject stages outside the eight-stage contract", () => {
  const details = new Uint8Array(28);
  details.set([1, 1, 7, 0]);
  details[14] = 8;
  assert.equal(
    decodeInfusionFrame({ profileId: 2, opcode: 0x20, seq: 2, payload: details }),
    null,
  );
});

test("infusion text waits for all UTF-8 bytes across a split code point", () => {
  const bytes = [0xe8, 0x8d, 0xaf, 0xe7, 0x89, 0xa9, 0x41]; // 药物A
  const first = appendInfusionTextChunk(undefined, {
    kind: "drug",
    total: bytes.length,
    offset: 0,
    bytes: bytes.slice(0, 4),
  });
  assert.equal(first.complete, false);
  const second = appendInfusionTextChunk(first.assembly, {
    kind: "drug",
    total: bytes.length,
    offset: 4,
    bytes: bytes.slice(4),
  });
  assert.equal(second.complete, true);
  assert.equal(second.text, "药物A");
});
