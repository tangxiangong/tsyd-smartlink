import {
  FrameType,
  type CprFrame,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";
import type { ResponseMatch } from "./response-matcher";
import { HistoryExportRejectedError } from "../protocol/history-export";

type Transport = "BLE" | "Wi-Fi";

const LOG_REQUESTS: readonly FrameTypeValue[] = [
  FrameType.LogDayRequest,
  FrameType.StoredLogRequest,
  FrameType.StoredLogDetailRequest,
  FrameType.LogStorageRequest,
  FrameType.LogModuleUsageRequest,
  FrameType.HistoryExportOpen,
  FrameType.HistoryExportDay,
];

const LOG_RESPONSES: readonly FrameTypeValue[] = [
  FrameType.LogDay,
  FrameType.StoredLog,
  FrameType.StoredLogDetail,
  FrameType.LogStorage,
  FrameType.LogModuleUsage,
  FrameType.HistoryExportOpened,
];

const STORED_LOG_TRACE_SAMPLE_INTERVAL = 50;
/** Profile 3 reads a STORED_LOG and a STORED_LOG_DETAIL per record; both are sampled. */
type StoredLogTraceKind = "request" | "response" | "detail-request" | "detail-response";
const storedLogTraceCounts: Record<`${Transport}-${StoredLogTraceKind}`, number> = {
  "BLE-request": 0,
  "BLE-response": 0,
  "BLE-detail-request": 0,
  "BLE-detail-response": 0,
  "Wi-Fi-request": 0,
  "Wi-Fi-response": 0,
  "Wi-Fi-detail-request": 0,
  "Wi-Fi-detail-response": 0,
};

export function isLogRequest(frameType: FrameTypeValue): boolean {
  return LOG_REQUESTS.includes(frameType);
}

export function expectsLogResponse(expected: readonly FrameTypeValue[]): boolean {
  return expected.some((frameType) => LOG_RESPONSES.includes(frameType));
}

export function traceLogRequest(
  transport: Transport,
  profileId: number,
  frameType: FrameTypeValue,
  seq: number,
  payload: ArrayLike<number>,
  expected: readonly FrameTypeValue[],
): void {
  if (!isLogRequest(frameType)) return;
  const sample = frameType === FrameType.StoredLogRequest
    ? nextStoredLogSample(transport, "request")
    : frameType === FrameType.StoredLogDetailRequest
      ? nextStoredLogSample(transport, "detail-request")
      : null;
  if (sample !== null && !sample.emit) return;
  console.debug(
    `[SmartLink][${transport}][log-request] profile=0x${hex(profileId, 4)}`
      + ` opcode=0x${hex(frameType, 2)} seq=${seq} payload_len=${payload.length}`
      + ` expected=${expected.map((value) => `0x${hex(value, 2)}`).join(",")}`
      + (sample ? ` sample_count=${sample.count}` : ""),
  );
}

export function traceLogResponse(
  transport: Transport,
  frame: CprFrame,
  match?: ResponseMatch,
): void {
  const logFrame = LOG_RESPONSES.includes(frame.frameType) || frame.frameType === FrameType.Error;
  if (!logFrame && match !== "profile-mismatch" && match !== "opcode-mismatch") return;
  const sample = match !== "expected" ? null
    : frame.frameType === FrameType.StoredLog ? nextStoredLogSample(transport, "response")
    : frame.frameType === FrameType.StoredLogDetail ? nextStoredLogSample(transport, "detail-response")
    : null;
  if (sample !== null && !sample.emit) return;
  console.debug(
    `[SmartLink][${transport}][log-response] profile=0x${hex(frame.profileId, 4)}`
      + ` opcode=0x${hex(frame.frameType, 2)} seq=${frame.seq}`
      + ` payload_len=${frame.payload.length}`
      + (match ? ` matcher=${match}` : "")
      + (frame.frameType === FrameType.Error && frame.payload[0] !== undefined
        ? ` reject_opcode=0x${hex(frame.payload[0], 2)}`
        : "")
      + (sample ? ` sample_count=${sample.count}` : ""),
  );
}

export function deviceErrorMessage(transport: Transport, frame: CprFrame): string {
  const rejectedOpcode = frame.payload[0];
  const suffix = rejectedOpcode === undefined ? "" : `：request_opcode=0x${hex(rejectedOpcode, 2)}`;
  return `设备返回${transport}错误帧${suffix}`;
}

/**
 * Preserves an explicit wireless export rejection while formatting ordinary device errors.
 * @param transport Transport used to receive the error frame.
 * @param frame Device ERROR frame.
 * @returns A typed history rejection when the device supplied an export status, otherwise a transport error.
 */
export function deviceResponseError(transport: Transport, frame: CprFrame): Error {
  const [opcode, status] = frame.payload;
  if (frame.payload.length === 2 &&
      (opcode === FrameType.HistoryExportOpen || opcode === FrameType.HistoryExportDay || opcode === FrameType.HistoryExportRead) &&
      (status === 1 || status === 2 || status === 3)) {
    return new HistoryExportRejectedError(status, opcode);
  }
  return new Error(deviceErrorMessage(transport, frame));
}

function hex(value: number, width: number): string {
  return Math.trunc(value).toString(16).toUpperCase().padStart(width, "0");
}

function nextStoredLogSample(transport: Transport, direction: StoredLogTraceKind) {
  const key = `${transport}-${direction}` as const;
  const count = storedLogTraceCounts[key] + 1;
  storedLogTraceCounts[key] = count;
  return {
    count,
    emit: count === 1 || count % STORED_LOG_TRACE_SAMPLE_INTERVAL === 0,
  };
}
