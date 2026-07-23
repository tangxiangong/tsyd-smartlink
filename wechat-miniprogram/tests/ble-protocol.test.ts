import assert from "node:assert/strict";
import test from "node:test";

import {
  BleProtocolError,
  FrameType,
  appendFrameBytes,
  decodeFrame,
  decodeHelloAckPayload,
  decodeLogDayPayload,
  decodeLogEventPayload,
  decodeStoredLogPayload,
  decodeStatusPayload,
  decodeStreamSamplePayload,
  decodeTargetsPayload,
  encodeFrame,
} from "../miniprogram/services/ble-protocol.ts";

test("encodes hello frame with desktop-compatible bytes", () => {
  assert.deepEqual(Array.from(encodeFrame(FrameType.Hello, 7, [])), [
    0xaa, 0x56, 0x01, 0x01, 0x07, 0x00, 0x52, 0x28,
  ]);
});

test("rejects frames with invalid crc", () => {
  const frame = encodeFrame(FrameType.GetStatus, 3, []);
  frame[frame.length - 1] ^= 0xff;

  assert.throws(() => decodeFrame(frame), BleProtocolError);
});

test("decodes status payload into mini-program state shape", () => {
  const status = decodeStatusPayload([0x01, 0x04, 0x39, 0x30, 0, 0, 87, 0x34, 0x12]);

  assert.deepEqual(status, {
    state: "running",
    mode: "30:2",
    runtimeSeconds: 12345,
    batteryPercent: 87,
    faultCode: 0x1234,
  });
});

test("decodes hello ack payload into device identity", () => {
  assert.deepEqual(decodeHelloAckPayload([1, 7, 2, 4, 9]), {
    protocolVersion: 1,
    modelId: 7,
    firmware: "2.4.9",
  });
});

test("decodes stream payload and respects validity flags", () => {
  const sample = decodeStreamSamplePayload([0xf4, 0x01, 0xb0, 0x04, 0xf4, 0x01, 0x2a, 0x01, 0x0b, 0x00]);

  assert.deepEqual(sample, {
    depthMm: 50,
    rateBpm: 120,
    tidalVolumeMl: null,
    etco2Mmhg: 29.8,
    flags: 0x000b,
  });
});

test("decodes targets payload from device settings", () => {
  const targets = decodeTargetsPayload([0xc2, 0x01, 0x4c, 0x04, 0xf4, 0x01]);

  assert.deepEqual(targets, {
    targetDepthMm: 45,
    targetRateBpm: 110,
    targetTidalVolumeMl: 500,
  });
});

test("decodes log payload and derives summary", () => {
  const log = decodeLogEventPayload([0x01, 0x02, 0x34, 0x12, 0x78, 0x56, 0xbc, 0x9a]);

  assert.deepEqual(log, {
    level: "WARN",
    module: "ventilation",
    code: 0x1234,
    arg0: 0x5678,
    arg1: 0x9abc,
    summary: "事件 0x1234，参数 0x5678 / 0x9ABC",
  });
  assert.throws(
    () => decodeLogEventPayload([0x00, 0x02, 0x34, 0x12, 0x78, 0x56, 0xbc, 0x9a]),
    /不支持的实时日志等级/,
  );
});

test("decodes stored log date and record payloads", () => {
  const date = 20260723;
  const dayPayload = new Uint8Array(11);
  dayPayload.set([2, 0, 1], 0);
  dayPayload.set(u32Le(date), 3);
  dayPayload.set(u32Le(42), 7);

  assert.deepEqual(decodeLogDayPayload(dayPayload), {
    totalDays: 2,
    valid: true,
    dateYyyymmdd: date,
    recordCount: 42,
  });
  assert.deepEqual(
    decodeStoredLogPayload([0x80, 0x4f, 0x78, 0x6a, 0, 6, 0x02, 0x06, 1, 0, 2, 0]),
    {
      timestampSec: 0x6a784f80,
      level: "INFO",
      module: "system",
      code: 0x0602,
      arg0: 1,
      arg1: 2,
      summary: "事件 0x0602，参数 0x0001 / 0x0002",
    },
  );
});

test("extracts complete frames from fragmented notification chunks", () => {
  const first = encodeFrame(FrameType.Status, 1, [0, 0, 0, 0, 0, 0, 0xff, 0, 0]);
  const second = encodeFrame(FrameType.StreamSample, 2, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  let buffer = new Uint8Array();

  const firstPass = appendFrameBytes(buffer, first.slice(0, 5));
  assert.equal(firstPass.frames.length, 0);
  buffer = firstPass.remaining;

  const secondPass = appendFrameBytes(buffer, [...first.slice(5), ...second]);
  assert.equal(secondPass.frames.length, 2);
  assert.equal(secondPass.frames[0].type, FrameType.Status);
  assert.equal(secondPass.frames[1].type, FrameType.StreamSample);
  assert.equal(secondPass.remaining.length, 0);
});

function u32Le(value: number) {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}
