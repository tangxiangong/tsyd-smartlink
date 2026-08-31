import assert from "node:assert/strict";
import test from "node:test";
import {
  appendInfusionTextChunk,
  decodeInfusionFrame,
  decodeInfusionLogFrame,
  INFUSION_PROFILE_ID,
} from "../miniprogram/protocol/infusion-protocol";

test("infusion profile decodes the same live vector as desktop", () => {
  const payload = new Uint8Array(32);
  payload.set([1, 0, 7, 7, 1, 2, 20, 0]);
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
  assert.equal(patch.mode, "volume");
  assert.equal(patch.specialState, "bolus");
  assert.equal(patch.flowRateMlPerHour, 60.25);
  assert.equal(patch.pressureKpa, 12);
});

test("infusion realtime logs accept only readable WARN/ERROR alarms", () => {
  const infoAction = Uint8Array.of(0, 1, 4, 1, 0, 0, 0, 0);
  assert.equal(decodeInfusionLogFrame({ profileId: 2, opcode: 0x30, seq: 0x80, payload: infoAction }, "wifi:pump"), null);
  const payload = Uint8Array.of(1, 1, 16, 2, 0, 0, 0, 0);
  const log = decodeInfusionLogFrame({ profileId: 2, opcode: 0x30, seq: 0x81, payload }, "wifi:pump");
  assert.ok(log);
  assert.equal(log.level, "WARN");
  assert.equal(log.module, "输液泵");
  assert.equal(log.eventName, "交流电源断开");
  assert.equal(log.code, 0x0210);
});

test("infusion status and mode details include ownership fields", () => {
  const status = decodeInfusionFrame({
    profileId: 2,
    opcode: 0x04,
    seq: 1,
    payload: Uint8Array.of(1, 4, 42, 0, 0, 0, 88, 12, 0, 1),
  });
  assert.deepEqual(status, {
    runState: "running",
    mode: "program",
    runtimeSeconds: 42,
    batteryPercent: 88,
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
