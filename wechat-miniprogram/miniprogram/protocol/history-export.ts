/** Wire payloads and record reassembly for SmartLink wireless history export. */

import {
  INJECTION_PROFILE_ID,
  INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN,
  decodeStoredLogPayload,
  storedLogPayloadLength,
} from "./cpr-protocol";
import { MAX_DEVICE_PAYLOAD_LEN, crc16Modbus, readU16Le, readU32Le, u16Le, u32Le } from "./device-protocol";
import type { HistoricalLogRecord } from "../services/types";

/** Maximum records allowed in one READ. */
export const HISTORY_EXPORT_MAX_RECORDS = 50;
/** Maximum DATA frame allowance per READ or CREDIT. */
export const HISTORY_EXPORT_MAX_CREDIT = 16;
/** DATA header bytes before the body fragment. */
const FRAGMENT_HEADER_BYTES = 6;

/** Descending physical record range within one snapshot directory entry. */
export interface HistoryExportRange {
  /** Date key for CPR and infusion pumps, or zero for syringe pumps. */
  key: number;
  /** Inclusive highest physical index. */
  highIndex: number;
  /** Number of records to read. */
  count: number;
}

/** Device-declared failure in the wireless export protocol. */
export class HistoryExportRejectedError extends Error {
  /**
   * Creates a protocol rejection with the status returned by the device.
   * @param status One for an expired snapshot, two for an invalid range, or three for a storage or busy error.
   * @param requestOpcode The rejected request opcode from the device's error frame, when present.
   */
  constructor(readonly status: 1 | 2 | 3, readonly requestOpcode?: number) {
    super(status === 1 ? "设备历史日志快照已失效，请重新导出"
      : status === 2 ? "设备拒绝了日志导出的读取范围" : "设备忙或无法读取历史日志");
  }
}

/**
 * Encodes OPEN or resume for a wireless export snapshot.
 * @param token Nonzero client-chosen snapshot identifier.
 * @param resume Whether to reuse the existing snapshot.
 * @returns Five-byte OPEN payload.
 */
export function encodeHistoryExportOpen(token: number, resume: boolean): Uint8Array {
  return Uint8Array.of(...u32Le(token), resume ? 1 : 0);
}

/**
 * Reads the device's batch limit and checks that it accepted this snapshot.
 * @param payload OPENED frame payload.
 * @param token Expected snapshot identifier.
 * @returns The device's maximum records per READ.
 * @throws Error if the payload is invalid or belongs to another export.
 */
export function decodeHistoryExportOpened(payload: Uint8Array, token: number): number {
  if (payload.length !== 5 || readU32Le(payload, 0) !== token || payload[4] < 1 || payload[4] > HISTORY_EXPORT_MAX_RECORDS) {
    throw new Error("设备返回的日志导出快照无效");
  }
  return payload[4];
}

/**
 * Encodes the lookup for a frozen directory entry.
 * @param token Snapshot identifier.
 * @param index Position in the frozen directory.
 * @returns Six-byte SNAP_DAY payload.
 */
export function encodeHistoryExportDay(token: number, index: number): Uint8Array {
  return Uint8Array.of(...u32Le(token), ...u16Le(index));
}

/**
 * Encodes a READ request for a descending range with the initial frame allowance.
 * @param token Snapshot identifier.
 * @param batchId Nonzero identifier for this attempt.
 * @param range Requested directory key, highest index, and record count.
 * @returns Eighteen-byte READ payload.
 */
export function encodeHistoryExportRead(token: number, batchId: number, range: HistoryExportRange): Uint8Array {
  return Uint8Array.of(
    ...u32Le(token), ...u32Le(batchId), ...u32Le(range.key), ...u32Le(range.highIndex),
    range.count, HISTORY_EXPORT_MAX_CREDIT,
  );
}

/**
 * Encodes an additional DATA frame allowance for an active batch.
 * @param token Snapshot identifier.
 * @param batchId Current batch identifier.
 * @param allowance Number of additional DATA frames permitted.
 * @returns Nine-byte CREDIT payload.
 */
export function encodeHistoryExportCredit(token: number, batchId: number, allowance: number): Uint8Array {
  return Uint8Array.of(...u32Le(token), ...u32Le(batchId), allowance);
}

/**
 * Extracts the body of the next in-order DATA frame.
 * @param payload DATA frame payload after matching the batch identifier.
 * @param fragmentIndex Expected zero-based fragment index.
 * @returns A view of the nonempty fragment body.
 * @throws Error if a fragment is malformed, duplicate, or out of order.
 */
export function decodeHistoryExportFragment(payload: Uint8Array, fragmentIndex: number): Uint8Array {
  if (payload.length <= FRAGMENT_HEADER_BYTES || payload.length > MAX_DEVICE_PAYLOAD_LEN || readU16Le(payload, 4) !== fragmentIndex) {
    throw new Error("设备日志批次分片缺失或顺序无效");
  }
  return payload.subarray(FRAGMENT_HEADER_BYTES);
}

/**
 * Checks END against the requested record count and the assembled byte stream.
 * @param payload END frame payload after matching the batch identifier.
 * @param records Number of records requested.
 * @param fragments Number of DATA frames received.
 * @param body All DATA bytes in order.
 * @throws HistoryExportRejectedError for a device-declared error or Error for malformed or incomplete data.
 */
export function validateHistoryExportEnd(payload: Uint8Array, records: number, fragments: number, body: Uint8Array): void {
  if (payload.length !== 10) throw new Error("设备日志批次结束帧长度无效");
  const status = payload[4];
  if (status === 1 || status === 2 || status === 3) throw new HistoryExportRejectedError(status);
  if (status !== 0 || payload[5] !== records || readU16Le(payload, 6) !== fragments || readU16Le(payload, 8) !== crc16Modbus(body)) {
    throw new Error("设备日志批次条数、分片或校验值不一致");
  }
}

/**
 * Returns the stream width of a complete record, including its length prefix and profile details.
 * @param profileId Negotiated SmartLink profile identifier.
 * @returns Bytes per complete record in the batch stream.
 * @throws CprProtocolError if the profile is unsupported.
 */
export function historyExportRecordWidth(profileId: number): number {
  const detailLength = profileId === INJECTION_PROFILE_ID ? INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN : 0;
  return 1 + storedLogPayloadLength(profileId) + detailLength;
}

/**
 * Reassembles complete records and applies the profile's existing payload validation.
 * @param body Verified DATA bytes in order.
 * @param range The range the client requested.
 * @param profileId Negotiated SmartLink profile identifier.
 * @returns Fully decoded records from highest to lowest physical index.
 * @throws Error if the record count, lengths, or record contents are invalid.
 */
export function decodeHistoryExportRecords(body: Uint8Array, range: HistoryExportRange, profileId: number): HistoricalLogRecord[] {
  const baseLength = storedLogPayloadLength(profileId);
  const recordWidth = historyExportRecordWidth(profileId);
  if (body.length !== range.count * recordWidth) throw new Error("设备日志批次记录长度无效");
  const records: HistoricalLogRecord[] = [];
  for (let record = 0; record < range.count; record += 1) {
    const offset = record * recordWidth;
    if (body[offset] !== baseLength) throw new Error("设备日志批次记录格式无效");
    const baseEnd = offset + 1 + baseLength;
    const detail = profileId === INJECTION_PROFILE_ID ? body.subarray(baseEnd, offset + recordWidth) : undefined;
    records.push(decodeStoredLogPayload(body.subarray(offset + 1, baseEnd), range.key, range.highIndex - record, profileId, detail));
  }
  return records;
}
