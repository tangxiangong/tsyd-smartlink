import {
  FrameType,
  type CprFrame,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";

export type WifiResponseMatch = "expected" | "error" | null;

export function matchWifiPendingResponse(
  pendingSeq: number,
  expected: readonly FrameTypeValue[],
  frame: CprFrame,
): WifiResponseMatch {
  if (pendingSeq !== frame.seq) return null;
  if (frame.frameType === FrameType.Error) return "error";
  return expected.includes(frame.frameType) ? "expected" : null;
}
