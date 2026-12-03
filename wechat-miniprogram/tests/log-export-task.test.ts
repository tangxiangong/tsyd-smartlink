import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateLogExportRemainingSeconds,
  logExportDeviceKey,
  logExportProgressPercent,
} from "../miniprogram/services/log-export-progress";

/** Profile corresponding to the export checkpoint used in this file. */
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

test("log export identity survives an endpoint change when product number is known", () => {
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

test("log export reaches 100% only once the final file is ready", () => {
  assert.equal(logExportProgressPercent(1_000, 1_000, false), 99);
  assert.equal(logExportProgressPercent(20, 1_000, true), 100);
  assert.equal(logExportProgressPercent(20, 0, true), 100);
  assert.equal(logExportProgressPercent(20, 0, false), null);
});
