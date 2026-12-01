import assert from "node:assert/strict";
import test from "node:test";
import {
  canonicalDeviceName,
  defaultDeviceAlias,
  deviceTypeIcon,
  identifyDevice,
} from "../miniprogram/services/device-identification";

test("numbered and unnumbered BLE and SoftAP devices share their product alias", () => {
  for (const model of ["TS-3003E", "TS-1003AH", "TS-1003BH"]) {
    for (const suffix of ["", "20260001", "-SETUP", "20260001-SETUP"]) {
      assert.equal(defaultDeviceAlias(model + suffix), identifyDevice(model).displayName);
      assert.equal(defaultDeviceAlias(model + suffix, "手术室 A"), "手术室 A");
    }
  }
});

test("a CPR device is named by type, however it is advertised", () => {
  for (const name of ["TS-3003D", "TS-3003D12345678", "TS-3003E", "TS-3003E12345678", "TS-3003E-SETUP", "ts-3003e"]) {
    const presentation = identifyDevice(name);
    assert.equal(presentation.type, "cpr");
    assert.equal(presentation.displayName, "心肺复苏机");
    assert.equal(deviceTypeIcon(presentation.type), "cpr-device");
  }
});

test("an unrecognised model falls back instead of claiming a type", () => {
  assert.equal(canonicalDeviceName("ts-3003d12345678", 1), "TS-3003D");
  const presentation = identifyDevice("TS-9999Z");
  assert.equal(presentation.type, "unknown");
  assert.equal(presentation.displayName, "未知型号");
  assert.equal(deviceTypeIcon(presentation.type), "devices");
});

test("all infusion pump models use the infusion workspace presentation", () => {
  for (const name of ["TS-1003A", "TS-1003A12345678", "TS-1003B", "ts-1003bh-setup"]) {
    const presentation = identifyDevice(name);
    assert.equal(presentation.type, "infusionPump");
    assert.equal(presentation.displayName, "输液泵");
    assert.equal(deviceTypeIcon(presentation.type), "infusion-pump");
    assert.match(canonicalDeviceName(name), /^TS-1003[AB]H?$/);
  }
});

test("profile 2 identifies an unnumbered LAN infusion pump", () => {
  const presentation = identifyDevice("192.168.1.25:18080", 2);
  assert.equal(presentation.type, "infusionPump");
  assert.equal(presentation.displayName, "输液泵");
  assert.equal(defaultDeviceAlias("192.168.1.25:18080", null, 2), "输液泵");
});

test("a LAN endpoint is identified by its protocol profile", () => {
  const presentation = identifyDevice("172.20.10.3:18080", 1);
  assert.equal(presentation.type, "cpr");
  assert.equal(presentation.displayName, "心肺复苏机");
  assert.equal(defaultDeviceAlias("172.20.10.3:18080", null, 1), "心肺复苏机");
  assert.equal(canonicalDeviceName("172.20.10.3:18080", 1), "TS-3003");
});
