import { describe, expect, test } from "bun:test";
import { estimateInfusionBatteryPercent } from "../src/lib/infusion-battery";
import { decodeInfusionFrame } from "../src/lib/infusion-protocol";

function decode(payload: number[]) {
  return decodeInfusionFrame({
    sessionId: "ble:pump", profileId: 2, opcode: 4, seq: 3,
    payload: payload,
  });
}

describe("3S infusion battery voltage", () => {
  test("decodes the firmware golden payload including the shifted alarm and charge fields", () => {
    expect(decode([1, 2, 0x2c, 1, 0, 0, 0xe0, 0x2e, 0, 0, 1])).toEqual({
      runState: "running", mode: "weight", runtimeSeconds: 300,
      batteryPercent: 80, faultCode: 0, chargeState: "charging",
    });
    expect(decode([0, 4, 0, 0, 0, 0, 0xe6, 0x2d, 20, 0, 2])).toMatchObject({
      batteryPercent: 63, faultCode: 20, chargeState: "complete",
    });
  });

  test("preserves unknown voltage without inventing an empty or full battery", () => {
    for (const mv of [0, 0xffff]) {
      expect(decode([0, 0, 0, 0, 0, 0, mv & 0xff, mv >> 8, 17, 0, 2])).toMatchObject({
        batteryPercent: null, faultCode: 17, chargeState: "complete",
      });
    }
  });

  test("rejects the old percentage payload and malformed voltage status", () => {
    expect(decode([1, 2, 0, 0, 0, 0, 85, 0, 0, 1])).toBeNull();
    expect(decode([1, 2, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 1, 0])).toBeNull();
    for (const [offset, value] of [[0, 3], [1, 8], [8, 21], [9, 1], [10, 3]]) {
      const payload = [1, 2, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 1];
      payload[offset] = value;
      expect(decode(payload)).toBeNull();
    }
  });

  test("uses the documented pack curve, clamps endpoints and interpolates millivolts", () => {
    const cases = [
      [9_000, 0], [9_700, 0], [10_500, 5], [10_800, 10], [11_100, 20],
      [11_400, 40], [11_550, 50], [11_700, 60], [11_750, 63],
      [11_850, 70], [12_000, 80], [12_300, 90], [12_600, 100], [13_000, 100],
    ];
    for (const [mv, expected] of cases) {
      expect(estimateInfusionBatteryPercent(mv)).toBe(expected);
    }
    for (const mv of [NaN, Infinity, -1, 0, 11.1, 0xffff, 0x10000]) {
      expect(estimateInfusionBatteryPercent(mv)).toBeNull();
    }
    let previous = 0;
    for (let mv = 9_000; mv <= 13_000; mv += 1) {
      const percent = estimateInfusionBatteryPercent(mv)!;
      expect(percent).toBeGreaterThanOrEqual(previous);
      expect(percent).toBeLessThanOrEqual(100);
      previous = percent;
    }
  });
});
