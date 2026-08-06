import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSoftApDevices, parseSoftApProductSuffix } from "../miniprogram/services/softap-discovery";

test("SoftAP discovery recognizes the desktop SSID format", () => {
  assert.equal(parseSoftApProductSuffix("TSYD-12345678-SETUP"), "12345678");
  assert.equal(parseSoftApProductSuffix("TSYD-1234-SETUP"), null);
});

test("SoftAP discovery filters, deduplicates, and sorts device hotspots", () => {
  assert.deepEqual(normalizeSoftApDevices([
      { SSID: "Home", signalStrength: 90 },
      { SSID: "TSYD-87654321-SETUP", signalStrength: 42 },
      { SSID: "TSYD-12345678-SETUP", signalStrength: 20 },
      { SSID: "TSYD-12345678-SETUP", signalStrength: 75 },
    ]), [
      {
        id: "setup-12345678",
        ssid: "TSYD-12345678-SETUP",
        displayName: "TS-3003E12345678",
        productSuffix: "12345678",
        signalStrength: 75,
      },
      {
        id: "setup-87654321",
        ssid: "TSYD-87654321-SETUP",
        displayName: "TS-3003E87654321",
        productSuffix: "87654321",
        signalStrength: 42,
      },
  ]);
});
