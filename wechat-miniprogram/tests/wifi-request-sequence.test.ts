import assert from "node:assert/strict";
import test from "node:test";
import {
  takeWifiRequestSequence,
  WIFI_REQUEST_SEQ_MAX,
  WIFI_REQUEST_SEQ_MIN,
} from "../miniprogram/transports/wifi-request-sequence";

test("WiFi request sequence wraps inside the client half of the sequence space", () => {
  let next = WIFI_REQUEST_SEQ_MIN;

  for (let expected = WIFI_REQUEST_SEQ_MIN; expected <= WIFI_REQUEST_SEQ_MAX; expected += 1) {
    const sequence = takeWifiRequestSequence(next);
    assert.equal(sequence.seq, expected);
    next = sequence.next;
  }

  assert.equal(next, WIFI_REQUEST_SEQ_MIN);
});

test("WiFi request sequence clamps an invalid saved value before advancing", () => {
  const sequence = takeWifiRequestSequence(0xe1);

  assert.deepEqual(sequence, {
    seq: WIFI_REQUEST_SEQ_MAX,
    next: WIFI_REQUEST_SEQ_MIN,
  });
});
