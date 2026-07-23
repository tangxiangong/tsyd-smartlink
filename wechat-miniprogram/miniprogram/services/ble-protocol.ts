export const TRANSPARENT_SERVICE_UUID = "55535343-FE7D-4AE5-8FA9-9FAFD205E455";
export const TRANSPARENT_TX_UUID = "49535343-8841-43F4-A8D4-ECBE34729BB3";
export const TRANSPARENT_RX_UUID = "49535343-1E4D-4BD9-BA61-23C647249616";

const MAGIC = [0xaa, 0x56] as const;
const VERSION = 0x01;
const MAX_PAYLOAD_LEN = 12;
const MIN_FRAME_LEN = 8;
const PAYLOAD_INDEX = 6;
const STREAM_SAMPLE_PAYLOAD_LEN = 10;
const TARGETS_PAYLOAD_LEN = 6;
const OPTIONAL_U16_INVALID = 0xffff;

const STREAM_DEPTH_VALID_BIT = 0;
const STREAM_RATE_VALID_BIT = 1;
const STREAM_TIDAL_VOLUME_VALID_BIT = 2;
const STREAM_ETCO2_VALID_BIT = 3;

export const FrameType = {
  Hello: 0x01,
  HelloAck: 0x02,
  GetStatus: 0x03,
  Status: 0x04,
  StartStream: 0x05,
  Ack: 0x06,
  Nack: 0x07,
  StopStream: 0x08,
  StreamSample: 0x20,
  Targets: 0x21,
  LogEvent: 0x30,
  LogAck: 0x31,
  LogDayRequest: 0x32,
  LogDay: 0x33,
  StoredLogRequest: 0x34,
  StoredLog: 0x35,
  Error: 0x7f,
} as const;

export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export type RunState = "idle" | "running" | "paused" | "fault";
export type CprMode =
  | "unknown"
  | "continuousCompression"
  | "continuousVentilation"
  | "15:2"
  | "30:2"
  | "50:2"
  | "ccv"
  | "child";

export type LogModule = "press" | "ventilation" | "battery" | "co2" | "ble" | "system" | "unknown";

export interface BleFrame {
  type: FrameType;
  seq: number;
  payload: Uint8Array;
}

export interface StatusPayload {
  state: RunState;
  mode: CprMode;
  runtimeSeconds: number;
  batteryPercent: number | null;
  faultCode: number;
}

export interface StreamSamplePayload {
  depthMm: number | null;
  rateBpm: number | null;
  tidalVolumeMl: number | null;
  etco2Mmhg: number | null;
  flags: number;
}

export interface TargetsPayload {
  targetDepthMm: number | null;
  targetRateBpm: number | null;
  targetTidalVolumeMl: number | null;
}

export interface LogEventPayload {
  level: "WARN" | "ERROR";
  module: LogModule;
  code: number;
  arg0: number;
  arg1: number;
  summary: string;
}

export interface LogDayPayload {
  totalDays: number;
  valid: boolean;
  dateYyyymmdd: number;
  recordCount: number;
}

export interface StoredLogPayload {
  timestampSec: number;
  level: "INFO" | "WARN" | "ERROR" | "DEBUG";
  module: LogModule;
  code: number;
  arg0: number;
  arg1: number;
  summary: string;
}

export interface HelloAckPayload {
  protocolVersion: number;
  modelId: number;
  firmware: string;
}

export class BleProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BleProtocolError";
  }
}

export function encodeFrame(type: FrameType, seq: number, payload: ArrayLike<number> = []): Uint8Array {
  if (payload.length > MAX_PAYLOAD_LEN) {
    throw new BleProtocolError("payload too long");
  }

  const frame = new Uint8Array(MIN_FRAME_LEN + payload.length);
  frame[0] = MAGIC[0];
  frame[1] = MAGIC[1];
  frame[2] = VERSION;
  frame[3] = type;
  frame[4] = seq & 0xff;
  frame[5] = payload.length;
  frame.set(Array.from(payload), PAYLOAD_INDEX);

  const crc = crc16Modbus(frame.slice(2, frame.length - 2));
  frame[frame.length - 2] = crc & 0xff;
  frame[frame.length - 1] = crc >> 8;
  return frame;
}

export function decodeFrame(bytes: ArrayLike<number>): BleFrame {
  const frame = toBytes(bytes);
  if (frame.length < MIN_FRAME_LEN) {
    throw new BleProtocolError("frame too short");
  }
  if (frame[0] !== MAGIC[0] || frame[1] !== MAGIC[1]) {
    throw new BleProtocolError("bad magic");
  }
  if (frame[2] !== VERSION) {
    throw new BleProtocolError("bad version");
  }

  const payloadLen = frame[5];
  if (payloadLen > MAX_PAYLOAD_LEN || frame.length !== MIN_FRAME_LEN + payloadLen) {
    throw new BleProtocolError("bad length");
  }

  const expected = readU16Le(frame, frame.length - 2);
  const actual = crc16Modbus(frame.slice(2, frame.length - 2));
  if (expected !== actual) {
    throw new BleProtocolError("bad crc");
  }

  if (!isFrameType(frame[3])) {
    throw new BleProtocolError("unknown frame type");
  }

  return {
    type: frame[3],
    seq: frame[4],
    payload: frame.slice(PAYLOAD_INDEX, PAYLOAD_INDEX + payloadLen),
  };
}

export function appendFrameBytes(
  previous: Uint8Array,
  chunk: ArrayLike<number> | ArrayBuffer,
): { frames: BleFrame[]; remaining: Uint8Array } {
  const chunkBytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : toBytes(chunk);
  let buffer = concatBytes(previous, chunkBytes);
  const frames: BleFrame[] = [];

  while (buffer.length >= MIN_FRAME_LEN) {
    const magicIndex = findMagic(buffer);
    if (magicIndex < 0) {
      return { frames, remaining: keepPossibleMagicPrefix(buffer) };
    }
    if (magicIndex > 0) {
      buffer = buffer.slice(magicIndex);
    }

    const payloadLen = buffer[5];
    const frameLen = MIN_FRAME_LEN + payloadLen;
    if (payloadLen > MAX_PAYLOAD_LEN) {
      buffer = buffer.slice(1);
      continue;
    }
    if (buffer.length < frameLen) {
      break;
    }

    frames.push(decodeFrame(buffer.slice(0, frameLen)));
    buffer = buffer.slice(frameLen);
  }

  return { frames, remaining: buffer };
}

export function decodeStatusPayload(payload: ArrayLike<number>): StatusPayload {
  const bytes = requirePayload(payload, 9);
  return {
    state: runState(bytes[0]),
    mode: cprMode(bytes[1]),
    runtimeSeconds: readU32Le(bytes, 2),
    batteryPercent: bytes[6] === 0xff ? null : bytes[6],
    faultCode: readU16Le(bytes, 7),
  };
}

export function decodeHelloAckPayload(payload: ArrayLike<number>): HelloAckPayload {
  const bytes = requirePayload(payload, 5);
  return {
    protocolVersion: bytes[0],
    modelId: bytes[1],
    firmware: `${bytes[2]}.${bytes[3]}.${bytes[4]}`,
  };
}

export function decodeStreamSamplePayload(payload: ArrayLike<number>): StreamSamplePayload {
  const bytes = requirePayload(payload, STREAM_SAMPLE_PAYLOAD_LEN);
  const flags = readU16Le(bytes, 8);
  return {
    depthMm: fixedX10IfValid(readU16Le(bytes, 0), flags, STREAM_DEPTH_VALID_BIT),
    rateBpm: fixedX10IfValid(readU16Le(bytes, 2), flags, STREAM_RATE_VALID_BIT),
    tidalVolumeMl: valueIfValid(readU16Le(bytes, 4), flags, STREAM_TIDAL_VOLUME_VALID_BIT),
    etco2Mmhg: fixedX10IfValid(readU16Le(bytes, 6), flags, STREAM_ETCO2_VALID_BIT),
    flags,
  };
}

export function decodeTargetsPayload(payload: ArrayLike<number>): TargetsPayload {
  const bytes = requirePayload(payload, TARGETS_PAYLOAD_LEN);
  return {
    targetDepthMm: optionalFixedX10(readU16Le(bytes, 0)),
    targetRateBpm: optionalFixedX10(readU16Le(bytes, 2)),
    targetTidalVolumeMl: optionalValue(readU16Le(bytes, 4)),
  };
}

export function decodeLogEventPayload(payload: ArrayLike<number>): LogEventPayload {
  const bytes = requirePayload(payload, 8);
  if (bytes[0] !== 0x01 && bytes[0] !== 0x02) {
    throw new BleProtocolError(`不支持的实时日志等级: 0x${bytes[0].toString(16).toUpperCase()}`);
  }
  const code = readU16Le(bytes, 2);
  const arg0 = readU16Le(bytes, 4);
  const arg1 = readU16Le(bytes, 6);
  return {
    level: bytes[0] === 0x01 ? "WARN" : "ERROR",
    module: logModule(bytes[1]),
    code,
    arg0,
    arg1,
    summary: `事件 0x${hex16(code)}，参数 0x${hex16(arg0)} / 0x${hex16(arg1)}`,
  };
}

export function decodeLogDayPayload(payload: ArrayLike<number>): LogDayPayload {
  const bytes = requirePayload(payload, 11);
  if (bytes[2] !== 0 && bytes[2] !== 1) {
    throw new BleProtocolError("invalid log day");
  }
  return {
    totalDays: readU16Le(bytes, 0),
    valid: bytes[2] === 1,
    dateYyyymmdd: readU32Le(bytes, 3),
    recordCount: readU32Le(bytes, 7),
  };
}

export function decodeStoredLogPayload(payload: ArrayLike<number>): StoredLogPayload {
  const bytes = requirePayload(payload, 12);
  const levels = ["INFO", "WARN", "ERROR", "DEBUG"] as const;
  const level = levels[bytes[4]];
  if (!level) {
    throw new BleProtocolError("invalid stored log level");
  }
  const code = readU16Le(bytes, 6);
  const arg0 = readU16Le(bytes, 8);
  const arg1 = readU16Le(bytes, 10);
  return {
    timestampSec: readU32Le(bytes, 0),
    level,
    module: logModule(bytes[5]),
    code,
    arg0,
    arg1,
    summary: `事件 0x${hex16(code)}，参数 0x${hex16(arg0)} / 0x${hex16(arg1)}`,
  };
}

export function crc16Modbus(bytes: ArrayLike<number>): number {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
    }
  }
  return crc & 0xffff;
}

function requirePayload(payload: ArrayLike<number>, expectedLen: number): Uint8Array {
  const bytes = toBytes(payload);
  if (bytes.length !== expectedLen) {
    throw new BleProtocolError("invalid payload");
  }
  return bytes;
}

function isFrameType(value: number): value is FrameType {
  return Object.values(FrameType).includes(value as FrameType);
}

function fixedX10IfValid(value: number, flags: number, validBit: number): number | null {
  return flags & (1 << validBit) ? value / 10 : null;
}

function valueIfValid(value: number, flags: number, validBit: number): number | null {
  return flags & (1 << validBit) ? value : null;
}

function optionalFixedX10(value: number): number | null {
  return value === OPTIONAL_U16_INVALID ? null : value / 10;
}

function optionalValue(value: number): number | null {
  return value === OPTIONAL_U16_INVALID ? null : value;
}

function runState(value: number): RunState {
  switch (value) {
    case 0:
      return "idle";
    case 1:
      return "running";
    case 2:
      return "paused";
    case 3:
      return "fault";
    default:
      throw new BleProtocolError("invalid run state");
  }
}

function cprMode(value: number): CprMode {
  switch (value) {
    case 0:
      return "unknown";
    case 1:
      return "continuousCompression";
    case 2:
      return "continuousVentilation";
    case 3:
      return "15:2";
    case 4:
      return "30:2";
    case 5:
      return "50:2";
    case 6:
      return "ccv";
    case 7:
      return "child";
    default:
      throw new BleProtocolError("invalid CPR mode");
  }
}

function logModule(value: number): LogModule {
  switch (value) {
    case 1:
      return "press";
    case 2:
      return "ventilation";
    case 3:
      return "battery";
    case 4:
      return "co2";
    case 5:
      return "ble";
    case 6:
      return "system";
    default:
      return "unknown";
  }
}

function readU16Le(bytes: ArrayLike<number>, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32Le(bytes: ArrayLike<number>, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

function toBytes(bytes: ArrayLike<number>): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : Uint8Array.from(Array.from(bytes));
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const next = new Uint8Array(left.length + right.length);
  next.set(left, 0);
  next.set(right, left.length);
  return next;
}

function findMagic(bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length - 1; i += 1) {
    if (bytes[i] === MAGIC[0] && bytes[i + 1] === MAGIC[1]) {
      return i;
    }
  }
  return -1;
}

function keepPossibleMagicPrefix(bytes: Uint8Array): Uint8Array {
  return bytes[bytes.length - 1] === MAGIC[0] ? bytes.slice(bytes.length - 1) : new Uint8Array();
}

function hex16(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}
