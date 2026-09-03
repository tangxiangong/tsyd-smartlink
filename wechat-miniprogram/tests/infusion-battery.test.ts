import assert from "node:assert/strict";
import test from "node:test";
import { estimateInfusionBatteryPercent } from "../miniprogram/protocol/infusion-battery";
import { decodeInfusionFrame } from "../miniprogram/protocol/infusion-protocol";
import { decodeDeviceFrame } from "../miniprogram/protocol/device-protocol";

function decode(payload: number[]) {
  return decodeInfusionFrame({ profileId: 2, opcode: 4, seq: 3, payload: Uint8Array.from(payload) });
}

test("3S battery decodes the firmware golden frame including voltage and charging", () => {
  const frame = decodeDeviceFrame([
    0xaa, 0x56, 1, 0, 2, 0, 4, 3, 11, 0,
    1, 2, 0x2c, 1, 0, 0, 0xe0, 0x2e, 0, 0, 1, 0x44, 0x36,
  ]);
  assert.deepEqual(decodeInfusionFrame(frame), {
    runState: "running", mode: "weight", runtimeSeconds: 300,
    batteryPercent: 80, faultCode: 0, chargeState: "charging",
  });
  const alarm = decode([0, 4, 0, 0, 0, 0, 0xe6, 0x2d, 20, 0, 2]);
  assert.equal(alarm?.batteryPercent, 63);
  assert.equal(alarm?.faultCode, 20);
  assert.equal(alarm?.chargeState, "complete");
});

test("3S battery preserves unknown voltage even when charging is complete", () => {
  for (const mv of [0, 0xffff]) {
    const status = decode([0, 0, 0, 0, 0, 0, mv & 0xff, mv >> 8, 17, 0, 2]);
    assert.ok(status);
    assert.equal(status.batteryPercent, null);
    assert.equal(status.faultCode, 17);
    assert.equal(status.chargeState, "complete");
  }
});

test("3S battery rejects old percentage payloads and malformed voltage status", () => {
  assert.equal(decode([1, 2, 0, 0, 0, 0, 85, 0, 0, 1]), null);
  assert.equal(decode([1, 2, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 1, 0]), null);
  for (const [offset, value] of [[0, 3], [1, 8], [8, 21], [9, 1], [10, 3]]) {
    const payload = [1, 2, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 1];
    payload[offset] = value;
    assert.equal(decode(payload), null);
  }
});

test("3S battery uses the documented pack curve, clamps and interpolates millivolts", () => {
  const cases = [
    [9_000, 0], [9_700, 0], [10_500, 5], [10_800, 10], [11_100, 20],
    [11_400, 40], [11_550, 50], [11_700, 60], [11_750, 63],
    [11_850, 70], [12_000, 80], [12_300, 90], [12_600, 100], [13_000, 100],
  ];
  for (const [mv, expected] of cases) assert.equal(estimateInfusionBatteryPercent(mv), expected);
  for (const mv of [NaN, Infinity, -1, 0, 11.1, 0xffff, 0x10000]) {
    assert.equal(estimateInfusionBatteryPercent(mv), null);
  }
  let previous = 0;
  for (let mv = 9_000; mv <= 13_000; mv += 1) {
    const percent = estimateInfusionBatteryPercent(mv)!;
    assert.ok(percent >= previous && percent <= 100);
    previous = percent;
  }
});
