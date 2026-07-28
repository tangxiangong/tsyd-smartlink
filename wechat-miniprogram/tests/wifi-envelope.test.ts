import assert from "node:assert/strict";
import test from "node:test";
import { FrameType, createCprFrame, encodeCprFrame } from "../miniprogram/protocol/cpr-protocol";
import { WifiEnvelopeParser, encodeWifiEnvelope } from "../miniprogram/protocol/wifi-envelope";

test("WiFi TCP envelope uses current desktop TSL1 format", () => {
  const envelope = encodeWifiEnvelope(encodeCprFrame(createCprFrame(FrameType.Hello, 0)));
  assert.equal(new TextDecoder().decode(envelope.slice(0, 6)), "TSL10C");
});

test("WiFi parser decodes split envelope and leading noise", () => {
  const valid = encodeWifiEnvelope(encodeCprFrame(createCprFrame(FrameType.Hello, 0)));
  const parser = new WifiEnvelopeParser();
  assert.deepEqual(parser.push(valid.slice(0, 10)), []);
  const decoded = parser.push(valid.slice(10));
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0] instanceof Error, false);

  const noisy = new Uint8Array(5 + valid.length);
  noisy.set(new TextEncoder().encode("noise"));
  noisy.set(valid, 5);
  const recovered = new WifiEnvelopeParser().push(noisy);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0] instanceof Error, false);
});
