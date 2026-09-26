import { test } from "node:test";
import assert from "node:assert/strict";
import { FrameType } from "../miniprogram/protocol/cpr-protocol";
import { traceLogRequest, traceLogResponse } from "../miniprogram/transports/log-protocol-diagnostics";

test("per-record detail frames are sampled like stored logs", () => {
  const original = console.debug;
  const lines: string[] = [];
  console.debug = (line: string) => { lines.push(line); };
  try {
    const detail = { profileId: 3, frameType: FrameType.StoredLogDetail, seq: 1, payload: new Uint8Array(32) };
    for (let i = 0; i < 100; i += 1) {
      traceLogRequest("BLE", 3, FrameType.StoredLogDetailRequest, 1, new Uint8Array(8), [FrameType.StoredLogDetail]);
      traceLogResponse("BLE", detail as never, "expected");
    }
  } finally {
    console.debug = original;
  }
  // First frame, then every 50th, for each direction.
  assert.equal(lines.filter((line) => line.includes("log-request")).length, 3);
  assert.equal(lines.filter((line) => line.includes("log-response")).length, 3);
});
