import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateLogExportRemainingSeconds,
  logExportDeviceKey,
} from "../miniprogram/services/log-export-progress";

test("log export identity survives an endpoint change when product number is known", () => {
  const profile = {
    sessionId: "wifi:1",
    transport: "wifi" as const,
    address: "192.168.1.20:18080",
    alias: "急救室",
    advertisedName: "TS-3003E",
    protocolVersion: "1.0",
    profileId: 1,
    firmware: "1.0.0",
    productNumber: "TS-3003E01234567",
  };
  assert.equal(
    logExportDeviceKey(profile),
    logExportDeviceKey({ ...profile, address: "192.168.1.88:18080" }),
  );
});

test("log export ETA excludes paused time supplied by the task checkpoint", () => {
  assert.equal(estimateLogExportRemainingSeconds(100, 400, 20_000), 60);
  assert.equal(estimateLogExportRemainingSeconds(0, 400, 20_000), null);
  assert.equal(estimateLogExportRemainingSeconds(400, 400, 20_000), 0);
});
