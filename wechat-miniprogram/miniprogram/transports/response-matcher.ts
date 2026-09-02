import {
  FrameType,
  type CprFrame,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";

export type ResponseMatch =
  | "expected"
  | "error"
  | "profile-mismatch"
  | "sequence-mismatch"
  | "opcode-mismatch";

export function matchPendingResponse(
  pendingProfileId: number,
  pendingSeq: number,
  expected: readonly FrameTypeValue[],
  frame: CprFrame,
): ResponseMatch {
  if (pendingProfileId !== frame.profileId) return "profile-mismatch";
  if (pendingSeq !== frame.seq) return "sequence-mismatch";
  if (frame.frameType === FrameType.Error) return "error";
  return expected.includes(frame.frameType) ? "expected" : "opcode-mismatch";
}
