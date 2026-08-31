import assert from "node:assert/strict";
import test from "node:test";
import {
  DeviceFrameStreamDecoder,
  DeviceProtocolError,
  crc16Modbus,
  createDeviceFrame,
  decodeDeviceFrame,
  encodeDeviceFrame,
  protocolVersionString,
} from "../miniprogram/protocol/device-protocol";

test("generic protocol is current desktop v1.0 and rejects legacy v3", () => {
  assert.equal(protocolVersionString(), "1.0");
  const legacy = encodeDeviceFrame(createDeviceFrame(1, 1, 1));
  legacy[2] = 3;
  assert.throws(() => decodeDeviceFrame(legacy), (error) =>
    error instanceof DeviceProtocolError && error.code === "bad-version");
});

test("generic frame round-trips unknown profiles and opcodes", () => {
  const expected = createDeviceFrame(0x4321, 0xe7, 9, [1, 2, 3]);
  const actual = decodeDeviceFrame(encodeDeviceFrame(expected));
  assert.equal(actual.profileId, expected.profileId);
  assert.equal(actual.opcode, expected.opcode);
  assert.equal(actual.seq, expected.seq);
  assert.deepEqual([...actual.payload], [...expected.payload]);
});

test("stream decoder reassembles the full 32-byte device payload", () => {
  const encoded = encodeDeviceFrame(createDeviceFrame(7, 3, 1, new Uint8Array(32).fill(0x5a)));
  const decoder = new DeviceFrameStreamDecoder();
  assert.deepEqual(decoder.push(encoded.slice(0, 20)), []);
  const result = decoder.push(encoded.slice(20));
  assert.equal(result.length, 1);
  assert.equal(result[0] instanceof Error, false);
  assert.equal(result[0] instanceof Error ? 0 : result[0].payload.length, 32);
});

test("CRC16 Modbus matches desktop golden vector", () => {
  assert.equal(crc16Modbus(new TextEncoder().encode("123456789")), 0x4b37);
});
