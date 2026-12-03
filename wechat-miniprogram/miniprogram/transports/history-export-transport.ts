/** Shared request lifecycle and backpressure for BLE and Wi-Fi history batches. */

import {
  FrameType,
  createCprFrame,
  decodeLogDayPayload,
  type CprFrame,
  type FrameType as FrameTypeValue,
  type LogDayPayload,
} from "../protocol/cpr-protocol";
import { readU32Le, u32Le } from "../protocol/device-protocol";
import {
  HISTORY_EXPORT_MAX_CREDIT,
  HistoryExportRejectedError,
  decodeHistoryExportFragment,
  decodeHistoryExportOpened,
  decodeHistoryExportRecords,
  encodeHistoryExportCredit,
  encodeHistoryExportDay,
  encodeHistoryExportOpen,
  encodeHistoryExportRead,
  historyExportRecordWidth,
  validateHistoryExportEnd,
  type HistoryExportRange,
} from "../protocol/history-export";
import {
  loadDeviceHistoryPage,
  validateHistoryPageRequest,
  type HistoryPageRequest,
} from "../services/history-page";
import type { HistoricalLogRecord, HistoryPage } from "../services/types";
import { ResponseTimeoutError, type BeforeRequestWrite } from "./request-write-lifecycle";

/** Additional sends of the same OPEN when no response arrives. */
const OPEN_RETRIES = 2;
/** Additional reads of an export range after closing and resuming its snapshot. */
const BATCH_RETRIES = 3;
/** Maximum time to wait for the next batch response or DATA fragment. */
const BATCH_IDLE_TIMEOUT_MS = 8_000;
/** Refresh before the device consumes the full allowance. */
const CREDIT_REFRESH_THRESHOLD = HISTORY_EXPORT_MAX_CREDIT / 2;

/** Monotonic batch identity across exports and reconnects in the same process. */
let lastBatchId = 0;

/** Delivers decoded frames or the error that ended the transport session. */
export type HistoryExportFrameListener = (incoming: CprFrame | Error) => void;

/** One reader's binding to a device snapshot, tracked even if OPEN times out. */
interface HistorySnapshotBinding {
  /** Token sent to the device. */
  readonly token: number;
  /** Whether the reader has finished and CLOSE still needs an acknowledgement. */
  closing: boolean;
}

/** Snapshot ownership shared by all history readers on one physical connection. */
export interface HistorySnapshotState {
  /** Binding that may still exist on the device. The session queue serializes changes. */
  binding: HistorySnapshotBinding | null;
}

/** Operations bound to a single authenticated, ordered transport session. */
export interface HistoryExportLink {
  /** Profile negotiated on this connection. */
  profileId: number;
  /** Snapshot ownership for this exact connection. */
  snapshot: HistorySnapshotState;
  /** @returns Whether this exact transport session is still active. */
  isCurrent(): boolean;
  /** @returns The next client request sequence, reserved for this caller. */
  nextSeq(): number;
  /**
   * Runs an operation while holding the ordinary request queue.
   * @param operation Work to execute on this session.
   * @returns The operation's result or rejection.
   */
  run<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * Sends a command that waits for one response on the ordinary request path.
   * @param type Command opcode.
   * @param payload Encoded command payload.
   * @param expected Expected successful response opcode.
   * @param seq Optional sequence shared by repeats of the same request.
   * @param beforeWrite Optional cancellation binding before the transport starts writing.
   * @returns The response frame or a rejected promise on timeout or transport failure.
   */
  request(
    type: FrameTypeValue,
    payload: Uint8Array,
    expected: FrameTypeValue,
    seq?: number,
    beforeWrite?: BeforeRequestWrite,
  ): Promise<CprFrame>;
  /**
   * Sends a frame to the device.
   * @param frame Data to send in one application frame.
   * @param onStart Callback run before writing any bytes. A thrown error abandons the write.
   * @returns A promise fulfilled after sending, or rejected if the write is abandoned or fails.
   */
  write(frame: CprFrame, onStart: () => void): Promise<void>;
  /**
   * Subscribes to frames and disconnect errors.
   * @param listener Frame and error callback.
   * @returns An idempotent unsubscription callback.
   */
  listen(listener: HistoryExportFrameListener): () => void;
}

/** Snapshot reader for one export attempt on a bound transport session. */
export interface WirelessHistoryExport {
  /**
   * Opens a snapshot or reattaches to the same snapshot after a pause or reconnect.
   * @param token Nonzero snapshot identity chosen by the client.
   * @param resume Whether the token was already opened successfully.
   * @returns A promise fulfilled after the device accepts the token, or rejected on failure.
   */
  open(token: number, resume: boolean): Promise<void>;
  /**
   * Applies the filters to the frozen directory and reads an export batch or a list page.
   * @param page Cursor, filters and list page limits.
   * @param onProgress Optional callback receiving the number of complete records received in this batch.
   * @returns A checked page and its next cursor, or a rejected promise if transport or validation fails.
   */
  readPage(page: HistoryPageRequest, onProgress?: (received: number) => void): Promise<HistoryPage>;
  /**
   * Interrupts the current snapshot open or batch read for pause, cancel, or backgrounding.
   * @param error Reason to reject the pending operation.
   */
  interrupt(error: Error): void;
  /**
   * Releases any remaining batch on the device while keeping the token resumable.
   * @returns A promise fulfilled after acknowledgement, or rejected when the link cannot close the batch.
   */
  close(): Promise<void>;
}

/** Session-bound reader for paged wireless log browsing. */
export interface WirelessHistoryPageReader {
  /**
   * Reads a filtered list page in batches.
   * @param page Cursor, filters and page limits selected in the list.
   * @param isCurrent Determines whether another list request superseded this page.
   * @param canOpenSnapshot Checks whether a local export depends on the device snapshot.
   * @returns The filtered list page or a rejected promise on failure.
   */
  readPage(page: HistoryPageRequest, isCurrent: () => boolean, canOpenSnapshot: () => boolean): Promise<HistoryPage>;
}

/**
 * Draws a nonzero snapshot token from WeChat's random-number provider.
 * @returns A randomly selected unsigned 32-bit value.
 * @throws If the runtime cannot supply the requested bytes.
 */
export async function newSnapshotToken(): Promise<number> {
  const { randomValues } = await wx.getRandomValues({ length: 4 });
  if (randomValues.byteLength !== 4) throw new Error("无法生成日志快照标识");
  return readU32Le(new Uint8Array(randomValues), 0) || 1;
}

/**
 * Creates a page reader that releases its snapshot binding before yielding the session queue.
 * @param link The authenticated session operations.
 * @returns A page reader that reuses the snapshot during continuation.
 */
export function createWirelessHistoryPageReader(link: HistoryExportLink): WirelessHistoryPageReader {
  /** Snapshot from the last successful list OPEN, reusable for continuation pages. */
  let token: number | null = null;

  return {
    readPage: (page, isCurrent, canOpenSnapshot) => link.run(async () => {
      const request = { ...page, profileId: link.profileId };
      validateHistoryPageRequest(request);
      if (!isCurrent()) throw new Error("日志查询已被新的请求取消");
      const continuing = request.cursor !== null || (request.skipRecords ?? 0) > 0;
      if (continuing && token === null) throw new HistoryExportRejectedError(1);
      const snapshotToken = continuing && token !== null ? token : await newSnapshotToken();
      if (!canOpenSnapshot()) throw new Error("请先完成或取消当前日志导出，再查询历史日志");
      // Keep OPEN, reads, and CLOSE within the same session operation.
      const reader = createWirelessHistoryExport({ ...link, run: (operation) => operation() }, isCurrent);
      let result: HistoryPage;
      try {
        await reader.open(snapshotToken, continuing);
        token = snapshotToken;
        result = await reader.readPage(request);
      } catch (error) {
        if (error instanceof HistoryExportRejectedError && error.status === 1) token = null;
        await reader.close().catch(() => undefined);
        throw error;
      }
      await reader.close().catch(() => reader.close());
      return result;
    }),
  };
}

/**
 * Closes a binding while the connection's operation queue is held.
 * @param link Operations for the connection that opened the snapshot.
 * @param binding The reader's ownership record. Its identity protects a reopened token.
 * @returns A promise fulfilled after acknowledgement or when this binding no longer owns the connection.
 * @throws If the current connection cannot confirm the release.
 */
async function closeSnapshotInQueue(link: HistoryExportLink, binding: HistorySnapshotBinding): Promise<void> {
  if (link.snapshot.binding !== binding) return;
  if (link.isCurrent()) {
    await link.request(FrameType.HistoryExportClose, u32Le(binding.token), FrameType.Ack);
  }
  link.snapshot.binding = null;
}

/**
 * Binds the common export protocol to an authenticated BLE or Wi-Fi session.
 * @param link Transport session operations.
 * @param queryCurrent For list reads, checks whether the page request is still current.
 * @returns A snapshot reader sharing the session's request queue.
 */
export function createWirelessHistoryExport(link: HistoryExportLink, queryCurrent?: () => boolean): WirelessHistoryExport {
  /** Ownership record for this reader's latest OPEN. */
  let binding: HistorySnapshotBinding | null = null;
  /** Maximum negotiated records per batch. */
  let maxRecords = 0;
  /** Fixed descriptor reused by subsequent batches in the same date or stream. */
  let cachedDay: { index: number; value: LogDayPayload } | null = null;
  /** Local reason this attempt can no longer issue reads. */
  let interrupted: Error | null = null;
  /** Cancellation callback for an active snapshot open or batch read. */
  let stopRequest: ((error: Error) => void) | null = null;

  /**
   * Checks that the active history reader can issue another request.
   * @throws Error after local interruption, supersession or session termination.
   */
  function requireActive(): void {
    if (interrupted) throw interrupted;
    if (!link.isCurrent()) throw new Error("设备连接已断开，重新连接后可继续导出");
    if (queryCurrent && !queryCurrent()) throw new Error("日志查询已被新的请求取消");
  }

  /**
   * Attaches the connection to the saved snapshot while holding the request queue.
   * @param snapshot The binding to record when the OPEN starts writing.
   * @param resume Whether this token identifies an existing firmware snapshot.
   * @returns A promise fulfilled after the device accepts the token, or rejected on failure.
   */
  async function openInQueue(snapshot: HistorySnapshotBinding, resume: boolean): Promise<void> {
    requireActive();
    const seq = link.nextSeq();
    const payload = encodeHistoryExportOpen(snapshot.token, resume);
    const retries = queryCurrent ? 0 : OPEN_RETRIES;
    for (let attempt = 0; ; attempt += 1) {
      requireActive();
      try {
        const response = await link.request(FrameType.HistoryExportOpen, payload, FrameType.HistoryExportOpened, seq, (cancel) => {
          requireActive();
          // An OPEN can bind the device even when its response is lost.
          link.snapshot.binding = snapshot;
          stopRequest = cancel;
        });
        requireActive();
        maxRecords = decodeHistoryExportOpened(response.payload, snapshot.token);
        return;
      } catch (error) {
        if (attempt === 0 && error instanceof HistoryExportRejectedError && link.snapshot.binding === snapshot) {
          link.snapshot.binding = null;
        }
        if (attempt >= retries || !(error instanceof ResponseTimeoutError)) throw error;
      } finally {
        stopRequest = null;
      }
    }
  }

  /**
   * Confirms that the queued read still owns the same open snapshot.
   * @param snapshot The binding captured when the read was requested.
   * @throws If the reader was interrupted, superseded or closed.
   */
  function requireBinding(snapshot: HistorySnapshotBinding): void {
    requireActive();
    if (link.snapshot.binding !== snapshot || snapshot.closing) throw new Error("日志快照已关闭");
  }

  return {
    async open(snapshotToken, resume) {
      await link.run(async () => {
        requireActive();
        const previous = link.snapshot.binding;
        if (previous) {
          if (!previous.closing) throw new Error("请先完成或取消当前日志导出，再查询历史日志");
          await closeSnapshotInQueue(link, previous);
        }
        binding = { token: snapshotToken, closing: false };
        maxRecords = 0;
        cachedDay = null;
        await openInQueue(binding, resume);
      });
    },
    readPage(page, onProgress) {
      const snapshot = binding;
      if (!snapshot || !maxRecords) return Promise.reject(new Error("设备日志导出快照尚未打开"));
      const request = queryCurrent ? page : { ...page, pageSize: maxRecords, scanSize: maxRecords };
      return loadDeviceHistoryPage({ ...request, profileId: link.profileId }, {
        isCurrent: () => !interrupted && link.isCurrent() && link.snapshot.binding === snapshot &&
          !snapshot.closing && (!queryCurrent || queryCurrent()),
        maxBatchRecords: maxRecords,
        stopAfterBatch: !queryCurrent,
        requestDay: (index) => link.run(async () => {
          requireBinding(snapshot);
          if (cachedDay?.index === index) return cachedDay.value;
          const response = await link.request(FrameType.HistoryExportDay, encodeHistoryExportDay(snapshot.token, index), FrameType.LogDay);
          const value = decodeLogDayPayload(response.payload);
          cachedDay = { index, value };
          return value;
        }),
        requestRecords: (key, highIndex, count) => link.run(async () => {
          const range = { key, highIndex, count };
          const retries = queryCurrent ? 1 : BATCH_RETRIES;
          for (let attempt = 0; ; attempt += 1) {
            requireBinding(snapshot);
            try {
              return await receiveHistoryBatch(link, snapshot.token, range, (stop) => { stopRequest = stop; }, onProgress);
            } catch (error) {
              requireActive();
              if (attempt >= retries || (error instanceof HistoryExportRejectedError && error.status !== 3)) throw error;
            }
            // CLOSE releases the connection binding. Resume the same snapshot before retrying.
            await closeSnapshotInQueue(link, snapshot);
            await openInQueue(snapshot, true);
            if (range.count > maxRecords) throw new Error("设备返回的日志批次上限已变化，请继续导出");
            onProgress?.(0);
          }
        }),
      });
    },
    interrupt(error) {
      interrupted = error;
      stopRequest?.(error);
    },
    close() {
      return link.run(async () => {
        if (!binding || link.snapshot.binding !== binding) return;
        binding.closing = true;
        await closeSnapshotInQueue(link, binding);
      });
    },
  };
}

/**
 * Reads, reassembles, and verifies one range without buffering other session traffic.
 * @param link Transport operations already inside the request queue.
 * @param token Open snapshot identifier.
 * @param range Frozen directory key and requested indices.
 * @param setStop Installs or removes the cancel callback for this attempt.
 * @param onProgress Optional complete-record count callback.
 * @returns Precisely the requested records, or a rejected promise if the attempt is incomplete or invalid.
 */
function receiveHistoryBatch(
  link: HistoryExportLink,
  token: number,
  range: HistoryExportRange,
  setStop: (stop: ((error: Error) => void) | null) => void,
  onProgress?: (received: number) => void,
): Promise<HistoricalLogRecord[]> {
  lastBatchId = ((lastBatchId + 1) >>> 0) || 1;
  const batchId = lastBatchId;
  const seq = link.nextSeq();
  const recordWidth = historyExportRecordWidth(link.profileId);
  const body = new Uint8Array(range.count * recordWidth);
  return new Promise((resolve, reject) => {
    let bytesReceived = 0;
    let fragments = 0;
    let remainingCredit = HISTORY_EXPORT_MAX_CREDIT;
    let creditPending = false;
    let started = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    /**
     * Clears attempt state and settles the batch.
     * @param result Complete records or the error terminating this attempt.
     */
    function finish(result: HistoricalLogRecord[] | Error): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      setStop(null);
      if (result instanceof Error) reject(result);
      else resolve(result);
    }

    /**
     * Rejects an arbitrary transport or protocol error.
     * @param error Failure to normalize into an Error for the receiver.
     */
    function fail(error: unknown): void {
      finish(error instanceof Error ? error : new Error(String(error)));
    }

    /** Starts a new deadline for valid progress on this batch. */
    function armIdleTimer(): void {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error("等待设备日志批次响应超时")), BATCH_IDLE_TIMEOUT_MS);
    }

    /** Grants only the space already freed by validated DATA frames. */
    function replenishCredit(): void {
      if (settled || creditPending || remainingCredit > CREDIT_REFRESH_THRESHOLD || bytesReceived === body.length) return;
      const allowance = HISTORY_EXPORT_MAX_CREDIT - remainingCredit;
      const frame = createCprFrame(FrameType.HistoryExportCredit, link.nextSeq(), encodeHistoryExportCredit(token, batchId, allowance), link.profileId);
      creditPending = true;
      void link.write(frame, () => {
        if (settled) throw new Error("日志批次已结束");
        remainingCredit += allowance;
      }).then(() => {
        creditPending = false;
        replenishCredit();
      }, fail);
    }

    /**
     * Processes this request's DATA, END or error while ordinary dispatch handles other traffic.
     * @param incoming Decoded frame or error from the transport session.
     */
    function receive(incoming: CprFrame | Error): void {
      if (incoming instanceof Error) return fail(incoming);
      if (settled || !started || incoming.profileId !== link.profileId || incoming.seq !== seq) return;
      const { frameType, payload } = incoming;
      try {
        if (frameType === FrameType.Error && payload[0] === FrameType.HistoryExportRead) {
          const status = payload[1];
          if (payload.length === 2 && (status === 1 || status === 2 || status === 3)) throw new HistoryExportRejectedError(status);
          throw new Error("设备拒绝了日志批次读取请求");
        }
        if (frameType !== FrameType.HistoryExportData && frameType !== FrameType.HistoryExportEnd) return;
        if (payload.length < 4) throw new Error("设备日志批次标识无效");
        if (readU32Le(payload, 0) !== batchId) return;
        if (frameType === FrameType.HistoryExportEnd) {
          const received = body.subarray(0, bytesReceived);
          validateHistoryExportEnd(payload, range.count, fragments, received);
          finish(decodeHistoryExportRecords(received, range, link.profileId));
          return;
        }

        const fragment = decodeHistoryExportFragment(payload, fragments);
        if (remainingCredit === 0 || fragment.length > body.length - bytesReceived) throw new Error("设备日志批次超出接收范围");
        const previousRecords = Math.floor(bytesReceived / recordWidth);
        body.set(fragment, bytesReceived);
        bytesReceived += fragment.length;
        fragments += 1;
        remainingCredit -= 1;
        armIdleTimer();
        const receivedRecords = Math.floor(bytesReceived / recordWidth);
        if (receivedRecords > previousRecords) onProgress?.(receivedRecords);
        replenishCredit();
      } catch (error) {
        fail(error);
      }
    }

    /** Detaches this batch when it settles, even on write failure or cancellation. */
    const unsubscribe = link.listen(receive);
    setStop(fail);
    const request = createCprFrame(FrameType.HistoryExportRead, seq, encodeHistoryExportRead(token, batchId, range), link.profileId);
    void link.write(request, () => {
      if (settled) throw new Error("日志批次已结束");
      started = true;
      armIdleTimer();
    }).catch(fail);
  });
}
