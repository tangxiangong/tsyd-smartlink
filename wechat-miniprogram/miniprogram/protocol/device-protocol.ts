export const DEVICE_MAGIC = Uint8Array.of(0xaa, 0x56);
export const DEVICE_VERSION_MAJOR = 1;
export const DEVICE_VERSION_MINOR = 0;
export const CORE_PROFILE_ID = 0;
export const MAX_DEVICE_PAYLOAD_LEN = 28;
export const MAX_DEVICE_FRAME_LEN = 40;
export const MIN_DEVICE_FRAME_LEN = 12;

const PROFILE_INDEX = 4;
const OPCODE_INDEX = 6;
const SEQ_INDEX = 7;
const PAYLOAD_LEN_INDEX = 8;
const PAYLOAD_INDEX = 10;

export interface DeviceFrame {
  profileId: number;
  opcode: number;
  seq: number;
  payload: Uint8Array;
}

export class DeviceProtocolError extends Error {
  readonly code:
    | "payload-too-long"
    | "frame-too-short"
    | "bad-magic"
    | "bad-version"
    | "bad-length"
    | "bad-crc";

  constructor(
    code:
      | "payload-too-long"
      | "frame-too-short"
      | "bad-magic"
      | "bad-version"
      | "bad-length"
      | "bad-crc",
  ) {
    super(code);
    this.code = code;
    this.name = "DeviceProtocolError";
  }
}

export function protocolVersionString(): string {
  return `${DEVICE_VERSION_MAJOR}.${DEVICE_VERSION_MINOR}`;
}

export function createDeviceFrame(
  profileId: number,
  opcode: number,
  seq: number,
  payload: ArrayLike<number> = [],
): DeviceFrame {
  if (payload.length > MAX_DEVICE_PAYLOAD_LEN) {
    throw new DeviceProtocolError("payload-too-long");
  }
  return {
    profileId: profileId & 0xffff,
    opcode: opcode & 0xff,
    seq: seq & 0xff,
    payload: Uint8Array.from(Array.from(payload)),
  };
}

export function encodeDeviceFrame(frame: DeviceFrame): Uint8Array {
  if (frame.payload.length > MAX_DEVICE_PAYLOAD_LEN) {
    throw new DeviceProtocolError("payload-too-long");
  }

  const out = new Uint8Array(MIN_DEVICE_FRAME_LEN + frame.payload.length);
  out.set(DEVICE_MAGIC, 0);
  out[2] = DEVICE_VERSION_MAJOR;
  out[3] = DEVICE_VERSION_MINOR;
  writeU16Le(out, 4, frame.profileId);
  out[OPCODE_INDEX] = frame.opcode;
  out[SEQ_INDEX] = frame.seq;
  writeU16Le(out, PAYLOAD_LEN_INDEX, frame.payload.length);
  out.set(frame.payload, PAYLOAD_INDEX);
  writeU16Le(out, out.length - 2, crc16Modbus(out.slice(2, -2)));
  return out;
}

export function decodeDeviceFrame(input: ArrayLike<number>): DeviceFrame {
  const frame = input instanceof Uint8Array ? input : Uint8Array.from(Array.from(input));
  if (frame.length < MIN_DEVICE_FRAME_LEN) throw new DeviceProtocolError("frame-too-short");
  if (frame.length > MAX_DEVICE_FRAME_LEN) throw new DeviceProtocolError("bad-length");
  if (frame[0] !== DEVICE_MAGIC[0] || frame[1] !== DEVICE_MAGIC[1]) {
    throw new DeviceProtocolError("bad-magic");
  }
  if (frame[2] !== DEVICE_VERSION_MAJOR || frame[3] !== DEVICE_VERSION_MINOR) {
    throw new DeviceProtocolError("bad-version");
  }

  const payloadLength = readU16Le(frame, PAYLOAD_LEN_INDEX);
  if (
    payloadLength > MAX_DEVICE_PAYLOAD_LEN ||
    frame.length !== MIN_DEVICE_FRAME_LEN + payloadLength
  ) {
    throw new DeviceProtocolError("bad-length");
  }

  const expected = readU16Le(frame, frame.length - 2);
  const actual = crc16Modbus(frame.slice(2, -2));
  if (expected !== actual) throw new DeviceProtocolError("bad-crc");

  return createDeviceFrame(
    readU16Le(frame, PROFILE_INDEX),
    frame[OPCODE_INDEX],
    frame[SEQ_INDEX],
    frame.slice(PAYLOAD_INDEX, PAYLOAD_INDEX + payloadLength),
  );
}

export class DeviceFrameStreamDecoder {
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array();

  push(chunk: ArrayBuffer | ArrayLike<number>): Array<DeviceFrame | DeviceProtocolError> {
    const bytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : Uint8Array.from(Array.from(chunk));
    this.buffer = concatBytes(this.buffer, bytes);
    const decoded: Array<DeviceFrame | DeviceProtocolError> = [];

    while (true) {
      const magicIndex = findMagic(this.buffer);
      if (magicIndex < 0) {
        this.buffer =
          this.buffer[this.buffer.length - 1] === DEVICE_MAGIC[0]
            ? this.buffer.slice(-1)
            : new Uint8Array();
        break;
      }
      if (magicIndex > 0) this.buffer = this.buffer.slice(magicIndex);
      if (this.buffer.length < PAYLOAD_INDEX) break;

      const payloadLength = readU16Le(this.buffer, PAYLOAD_LEN_INDEX);
      if (payloadLength > MAX_DEVICE_PAYLOAD_LEN) {
        this.buffer = this.buffer.slice(1);
        decoded.push(new DeviceProtocolError("bad-length"));
        continue;
      }

      const frameLength = MIN_DEVICE_FRAME_LEN + payloadLength;
      if (this.buffer.length < frameLength) break;
      try {
        decoded.push(decodeDeviceFrame(this.buffer.slice(0, frameLength)));
        this.buffer = this.buffer.slice(frameLength);
      } catch (error) {
        decoded.push(
          error instanceof DeviceProtocolError ? error : new DeviceProtocolError("bad-length"),
        );
        this.buffer = this.buffer.slice(1);
      }
    }

    return decoded;
  }
}

export function crc16Modbus(bytes: ArrayLike<number>): number {
  let crc = 0xffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
    }
  }
  return crc & 0xffff;
}

export function readU16Le(bytes: ArrayLike<number>, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function readU32Le(bytes: ArrayLike<number>, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

export function u16Le(value: number): Uint8Array {
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);
}

export function u32Le(value: number): Uint8Array {
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  );
}

function writeU16Le(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const combined = new Uint8Array(left.length + right.length);
  combined.set(left, 0);
  combined.set(right, left.length);
  return combined;
}

function findMagic(bytes: Uint8Array): number {
  for (let index = 0; index < bytes.length - 1; index += 1) {
    if (bytes[index] === DEVICE_MAGIC[0] && bytes[index + 1] === DEVICE_MAGIC[1]) return index;
  }
  return -1;
}
