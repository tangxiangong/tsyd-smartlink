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
import { matchWifiPendingResponse } from "../miniprogram/transports/wifi-response-matcher";

test("WiFi pending response ignores high-half async status before encoded direct status", () => {
  const sequence = takeWifiRequestSequence(WIFI_REQUEST_SEQ_MIN);
  const asyncStatus = createCprFrame(FrameType.Status, 0x80);
  const directStatus = decodeCprFrame(
    encodeCprFrame(createCprFrame(FrameType.Status, sequence.seq)),
  );

  assert.deepEqual({
    asyncMatch: matchWifiPendingResponse(
      sequence.seq,
      [FrameType.Status],
      asyncStatus,
    ),
    directMatch: matchWifiPendingResponse(
      sequence.seq,
      [FrameType.Status],
      directStatus,
    ),
    directSeq: directStatus.seq,
  }, {
    asyncMatch: null,
    directMatch: "expected",
    directSeq: WIFI_REQUEST_SEQ_MIN,
  });
});
