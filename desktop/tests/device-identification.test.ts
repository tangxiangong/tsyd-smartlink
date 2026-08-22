import { describe, expect, test } from "bun:test";
import {
  defaultDeviceAlias,
  identifyDevice,
} from "../src/lib/device-identification";
import { rssiSignal } from "../src/lib/signal";

describe("identifyDevice", () => {
  test("identifies a CPR device from the TS-3003E Bluetooth name prefix", () => {
    expect(identifyDevice("TS-3003E20260001", "zh-CN")).toEqual({
      type: "cpr",
      displayName: "心肺复苏机",
    });
    expect(identifyDevice("ts-3003e-demo", "en").displayName).toBe("CPR Device");
  });

  test("keeps unsupported Bluetooth names visually generic", () => {
    expect(identifyDevice("TSYD-UNKNOWN", "zh-CN")).toEqual({
      type: "unknown",
      displayName: "未知型号",
    });
  });
});

describe("defaultDeviceAlias", () => {
  test("uses the same product alias for BLE, SoftAP, and LAN CPR identities", () => {
    expect(defaultDeviceAlias("TS-3003E20260001", "zh-CN")).toBe("心肺复苏机");
    expect(defaultDeviceAlias("TS-3003E20260001-SETUP", "zh-CN")).toBe("心肺复苏机");
    expect(defaultDeviceAlias("ts-3003e-lan", "en")).toBe("CPR Device");
  });

  test("keeps a saved alias ahead of every generated default", () => {
    expect(defaultDeviceAlias("TS-3003E20260001", "zh-CN", "急救车 A")).toBe("急救车 A");
  });

  test("keeps an unknown transport name instead of naming it unknown model", () => {
    expect(defaultDeviceAlias("TS-5000X", "zh-CN")).toBe("TS-5000X");
  });
});

describe("rssiSignal", () => {
  test("maps RSSI thresholds to icon levels", () => {
    expect(rssiSignal()).toBe("unknown");
    expect(rssiSignal(-65)).toBe("strong");
    expect(rssiSignal(-66)).toBe("medium");
    expect(rssiSignal(-80)).toBe("medium");
    expect(rssiSignal(-81)).toBe("weak");
  });
});
