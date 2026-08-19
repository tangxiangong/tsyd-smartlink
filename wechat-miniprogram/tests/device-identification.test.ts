import assert from "node:assert/strict";
import test from "node:test";
import {
  deviceTypeIcon,
  identifyDevice,
} from "../miniprogram/services/device-identification";

test("a CPR device is named by type, however it is advertised", () => {
  for (const name of ["TS-3003E", "TS-3003E12345678", "TS-3003E-SETUP", "ts-3003e"]) {
    const presentation = identifyDevice(name);
    assert.equal(presentation.type, "cpr");
    assert.equal(presentation.displayName, "心肺复苏机");
    assert.equal(deviceTypeIcon(presentation.type), "cpr-device");
  }
});

test("an unrecognised model falls back instead of claiming a type", () => {
  const presentation = identifyDevice("TS-9999Z");
  assert.equal(presentation.type, "unknown");
  assert.equal(presentation.displayName, "未知型号");
  assert.equal(deviceTypeIcon(presentation.type), "devices");
});
