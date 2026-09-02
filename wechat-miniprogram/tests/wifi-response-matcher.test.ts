import assert from "node:assert/strict";
import test from "node:test";
import {
  FrameType,
  createCprFrame,
  decodeCprFrame,
  encodeCprFrame,
} from "../miniprogram/protocol/cpr-protocol";
import {
  WIFI_REQUEST_SEQ_MIN,
  takeWifiRequestSequence,
} from "../miniprogram/transports/wifi-request-sequence";
import { deviceErrorMessage } from "../miniprogram/transports/log-protocol-diagnostics";
import { matchPendingResponse } from "../miniprogram/transports/response-matcher";

test("WiFi pending response ignores high-half async status before encoded direct status", () => {
  const sequence = takeWifiRequestSequence(WIFI_REQUEST_SEQ_MIN);
  const asyncStatus = createCprFrame(FrameType.Status, 0x80);
  const directStatus = decodeCprFrame(
    encodeCprFrame(createCprFrame(FrameType.Status, sequence.seq)),
  );

  assert.deepEqual({
    asyncMatch: matchPendingResponse(
      1,
      sequence.seq,
      [FrameType.Status],
      asyncStatus,
    ),
    directMatch: matchPendingResponse(
      1,
      sequence.seq,
      [FrameType.Status],
      directStatus,
    ),
    directSeq: directStatus.seq,
  }, {
    asyncMatch: "sequence-mismatch",
    directMatch: "expected",
    directSeq: WIFI_REQUEST_SEQ_MIN,
  });
});

test("log requests finish immediately on a same-profile same-sequence device error", () => {
  for (const rejectedOpcode of [FrameType.LogDayRequest, FrameType.LogStorageRequest]) {
    const errorFrame = createCprFrame(FrameType.Error, 7, [rejectedOpcode], 2);
    assert.equal(
      matchPendingResponse(2, 7, [FrameType.LogDay, FrameType.LogStorage], errorFrame),
      "error",
    );
    assert.match(
      deviceErrorMessage("BLE", errorFrame),
      new RegExp(`0x${rejectedOpcode.toString(16).toUpperCase()}`),
    );
  }
});

test("log response matcher diagnoses profile and opcode mismatches without settling", () => {
  assert.equal(
    matchPendingResponse(
      2,
      9,
      [FrameType.LogStorage],
      createCprFrame(FrameType.LogStorage, 9, [], 1),
    ),
    "profile-mismatch",
  );
  assert.equal(
    matchPendingResponse(
      2,
      9,
      [FrameType.LogStorage],
      createCprFrame(FrameType.LogDay, 9, [], 2),
    ),
    "opcode-mismatch",
  );
});
