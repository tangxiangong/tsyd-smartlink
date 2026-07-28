import {
  MAX_DEVICE_FRAME_LEN,
  decodeDeviceFrame,
  type DeviceFrame,
} from "./device-protocol";

const PREFIX = Uint8Array.of(0x54, 0x53, 0x4c, 0x31);
const MAX_TEXT_LENGTH = PREFIX.length + 2 + MAX_DEVICE_FRAME_LEN * 2;

export function encodeWifiEnvelope(frame: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(PREFIX.length + 2 + frame.length * 2);
  out.set(PREFIX, 0);
  out[4] = hexDigit(frame.length >> 4);
  out[5] = hexDigit(frame.length);
  for (let index = 0; index < frame.length; index += 1) {
    out[6 + index * 2] = hexDigit(frame[index] >> 4);
    out[7 + index * 2] = hexDigit(frame[index]);
  }
  return out;
}

export class WifiEnvelopeParser {
  private buffer: Uint8Array<ArrayBufferLike> = new Uint8Array();

  push(chunk: ArrayBuffer | ArrayLike<number>): Array<DeviceFrame | Error> {
    const bytes = chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : Uint8Array.from(Array.from(chunk));
    this.buffer = concat(this.buffer, bytes);
    const frames: Array<DeviceFrame | Error> = [];

    while (true) {
      this.resync();
      if (this.buffer.length < 6) break;

      let frameLength: number;
      try {
        frameLength = (hexValue(this.buffer[4]) << 4) | hexValue(this.buffer[5]);
      } catch (error) {
        frames.push(error as Error);
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (frameLength < 1 || frameLength > MAX_DEVICE_FRAME_LEN) {
        frames.push(new Error("invalid-length"));
        this.buffer = this.buffer.slice(1);
        continue;
      }

      const needed = 6 + frameLength * 2;
      if (this.buffer.length < needed) break;
      try {
        const raw = new Uint8Array(frameLength);
        for (let index = 0; index < frameLength; index += 1) {
          raw[index] =
            (hexValue(this.buffer[6 + index * 2]) << 4) |
            hexValue(this.buffer[7 + index * 2]);
        }
        frames.push(decodeDeviceFrame(raw));
        this.buffer = this.buffer.slice(needed);
      } catch (error) {
        frames.push(error instanceof Error ? error : new Error(String(error)));
        this.buffer = this.buffer.slice(1);
      }
    }

    if (this.buffer.length > MAX_TEXT_LENGTH) {
      const lastPrefixStart = this.buffer.lastIndexOf(PREFIX[0]);
      this.buffer = lastPrefixStart < 0 ? new Uint8Array() : this.buffer.slice(lastPrefixStart);
    }
    return frames;
  }

  private resync(): void {
    while (
      this.buffer.length >= PREFIX.length &&
      !PREFIX.every((byte, index) => this.buffer[index] === byte)
    ) {
      this.buffer = this.buffer.slice(1);
    }
  }
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
}

function hexDigit(value: number): number {
  const nibble = value & 0x0f;
  return nibble <= 9 ? 0x30 + nibble : 0x41 + nibble - 10;
}

function hexValue(value: number): number {
  if (value >= 0x30 && value <= 0x39) return value - 0x30;
  if (value >= 0x41 && value <= 0x46) return value - 0x41 + 10;
  if (value >= 0x61 && value <= 0x66) return value - 0x61 + 10;
  throw new Error("invalid-hex");
}
