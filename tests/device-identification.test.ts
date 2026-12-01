import { describe, expect, test } from "bun:test";
import {
  canonicalDeviceName,
  injectionPumpModelName,
  defaultDeviceAlias,
  identifyDevice,
  recognizedDeviceModelName,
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

  test("identifies every CPR variant before pairing and preserves its model after connection", () => {
    for (const variant of ["A", "B", "C", "D", "E"]) {
      const model = `TS-3003${variant}`;
      for (const suffix of ["", "20260001", "-SETUP", "20260001-SETUP"]) {
        const name = model.toLowerCase() + suffix;
        expect(identifyDevice(name, "zh-CN")).toEqual({ type: "cpr", displayName: "心肺复苏机" });
        expect(defaultDeviceAlias(name, "zh-CN")).toBe("心肺复苏机");
        expect(recognizedDeviceModelName(name, 1)).toBe(model);
      }
    }
    expect(identifyDevice("TS-3003F", "zh-CN").type).toBe("unknown");
    expect(recognizedDeviceModelName("172.20.10.3:18080", 1)).toBeNull();
  });

  test("keeps unsupported Bluetooth names visually generic", () => {
    expect(identifyDevice("TSYD-UNKNOWN", "zh-CN")).toEqual({
      type: "unknown",
      displayName: "未知型号",
    });
  });

  test("identifies a CPR device from its protocol profile when LAN has no serial", () => {
    expect(identifyDevice("172.20.10.3:18080", "zh-CN", 1)).toEqual({
      type: "cpr",
      displayName: "心肺复苏机",
    });
  });

  test("identifies all supported infusion-pump models and profile 2", () => {
    for (const model of ["TS-1003A", "TS-1003B", "TS-1003AH", "TS-1003BH"]) {
      expect(identifyDevice(`${model}-PREVIEW`, "zh-CN")).toEqual({
        type: "infusionPump",
        displayName: "输液泵",
      });
    }
    expect(identifyDevice("192.168.1.25:18080", "en", 2)).toEqual({
      type: "infusionPump",
      displayName: "Infusion Pump",
    });
  });
});

describe("defaultDeviceAlias", () => {
  test("numbering and transport do not change default aliases or overwrite user aliases", () => {
    for (const model of ["TS-3003E", "TS-1003AH", "TS-1003BH"]) {
      for (const suffix of ["", "20260001", "-SETUP", "20260001-SETUP"]) {
        for (const locale of ["zh-CN", "en"] as const) {
          const name = model + suffix;
          expect(defaultDeviceAlias(name, locale)).toBe(identifyDevice(model, locale).displayName);
          expect(defaultDeviceAlias(name, locale, "手术室 A")).toBe("手术室 A");
          expect(defaultDeviceAlias(name, locale, "  ")).toBe(identifyDevice(model, locale).displayName);
        }
      }
    }
  });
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

  test("uses the protocol profile instead of an IP address for a LAN alias", () => {
    expect(defaultDeviceAlias("172.20.10.3:18080", "zh-CN", null, 1)).toBe(
      "心肺复苏机",
    );
  });

  test("uses the same localized alias for both infusion-pump models", () => {
    expect(defaultDeviceAlias("TS-1003AH-20260001", "zh-CN")).toBe("输液泵");
    expect(defaultDeviceAlias("TS-1003BH-20260002", "en")).toBe("Infusion Pump");
  });
});

describe("canonicalDeviceName", () => {
  test("separates an unnumbered LAN endpoint from its persisted model name", () => {
    expect(canonicalDeviceName("172.20.10.3:18080", 1)).toBe("TS-3003");
  });

  test("keeps the exact infusion-pump model while dropping trailing identity suffixes", () => {
    expect(canonicalDeviceName("TS-1003AH-LOCAL")).toBe("TS-1003AH");
    expect(canonicalDeviceName("ts-1003bh-20260002")).toBe("TS-1003BH");
  });
});

describe("recognizedDeviceModelName", () => {
  test("does not turn an unknown endpoint into a visible model", () => {
    expect(recognizedDeviceModelName("172.20.10.3:18080", 0x22)).toBeNull();
    expect(recognizedDeviceModelName("192.168.1.109:18080", 2)).toBeNull();
    expect(recognizedDeviceModelName("输液泵", 2)).toBeNull();
    expect(recognizedDeviceModelName("TS-1003AH20260001", 2)).toBe("TS-1003AH");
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

test("injection name boundaries match Rust BLE and SoftAP profile selection", () => {
  for (const base of ["TS-1002A", "TS-1002B", "TS-1002C"]) {
    for (const heated of ["", "H"]) {
      for (const suffix of ["", "12345678"]) {
        for (const setup of ["", "-SETUP"]) {
          const name = `  ${base}${heated}${suffix}${setup}  `.toLowerCase();
          expect(injectionPumpModelName(name)).toBe(`${base}${heated}`);
        }
      }
    }
  }
  for (const name of ["TS-1002CHjunk", "TS-1002C123", "TS-1002AH123456789", "TS-1002D"]) {
    expect(injectionPumpModelName(name)).toBeNull();
  }
});
