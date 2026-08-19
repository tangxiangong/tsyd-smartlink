import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSoftApDevices } from "../miniprogram/services/softap-discovery";

test("SoftAP discovery filters, deduplicates, and sorts device hotspots", () => {
  assert.deepEqual(normalizeSoftApDevices([
      { SSID: "Home", signalStrength: 90 },
      { SSID: "TSYD-12345678-SETUP", signalStrength: 95 },
      { SSID: "TS-3003E87654321-SETUP", signalStrength: 42 },
      { SSID: "TS-3003E12345678-SETUP", signalStrength: 20 },
      { SSID: "TS-3003E12345678-SETUP", signalStrength: 75 },
    ]), [
      {
        id: "TS-3003E12345678-SETUP",
        ssid: "TS-3003E12345678-SETUP",
        displayName: "TS-3003E12345678",
        productSuffix: "12345678",
        signalStrength: 75,
      },
      {
        id: "TS-3003E87654321-SETUP",
        ssid: "TS-3003E87654321-SETUP",
        displayName: "TS-3003E87654321",
        productSuffix: "87654321",
        signalStrength: 42,
      },
  ]);
});

test("SoftAP discovery keeps unnumbered products distinct by SSID", () => {
  assert.deepEqual(
    normalizeSoftApDevices([
      { SSID: "TS-5000X-SETUP", signalStrength: 30 },
      { SSID: "TS-6000Y-SETUP", signalStrength: 30 },
    ]).map((device) => device.id),
    ["TS-5000X-SETUP", "TS-6000Y-SETUP"],
  );
});
