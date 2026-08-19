import {
  CPR_PROFILE_ID,
  FrameType,
  createCprFrame,
} from "../../miniprogram/protocol/cpr-protocol";
import { createDeviceFrame, encodeDeviceFrame } from "../../miniprogram/protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../../miniprogram/protocol/wifi-envelope";

export { CPR_PROFILE_ID, FrameType };

export interface SentFrame {
  frameType: number;
  seq: number;
  payload: number[];
}

/** Builds the exact bytes the device would put on the wire for one frame. */
export function encodeFixtureFrame(
  frameType: number,
  seq: number,
  payload: ArrayLike<number>,
): ArrayBuffer {
  const frame = createCprFrame(frameType as never, seq, payload);
  const raw = encodeDeviceFrame(
    createDeviceFrame(CPR_PROFILE_ID, frame.frameType, frame.seq, frame.payload),
  );
  return Uint8Array.from(encodeWifiEnvelope(raw)).buffer as ArrayBuffer;
}

/** Decodes what the client wrote, through the production envelope parser. */
export function decodeFixtureFrame(data: ArrayBuffer): SentFrame {
  const decoded = new WifiEnvelopeParser().push(data);
  if (decoded.length !== 1) throw new Error(`expected one framed write, saw ${decoded.length}`);
  const frame = decoded[0];
  if (frame instanceof Error) throw frame;
  if (frame.profileId !== CPR_PROFILE_ID) throw new Error("unexpected profile id");
  return { frameType: frame.opcode, seq: frame.seq, payload: [...frame.payload] };
}
