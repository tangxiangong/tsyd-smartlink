import { tcpSocketBudget } from "../services/tcp-socket-budget";
import { decodeInjectionLogFrame, decodeInjectionFrame, INJECTION_PROFILE_ID } from "../protocol/injection-protocol";
import Taro from "@tarojs/taro";
import {
  CPR_PROFILE_ID,
  FrameType,
  createCprFrame,
  decodeBatteryPayload,
  decodeUsageTimePage,
  combineUsageTimePages,
  decodeHelloAckPayload,
  decodeLogDayPayload,
  decodeLogEventPayload,
  decodeLogModuleUsagePayload,
  decodeLogStoragePayload,
  decodeSessionClosing,
  decodeStatusPayload,
  decodeStoredLogPayload,
  decodeStreamSamplePayload,
  decodeTargetsPayload,
  decodeWifiAuthResult,
  type CprFrame,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";
import {
  createDeviceFrame,
  encodeDeviceFrame,
  u16Le,
  u32Le,
  type DeviceFrame,
} from "../protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../protocol/wifi-envelope";
import { encodeUtf8 } from "../protocol/utf8";
import type { DeviceProfile, HistoricalLogRecord, HistoryPage, LogStorageInfo } from "../services/types";
import { loadDeviceHistoryPage, type HistoryPageRequest } from "../services/history-page";
import { WIFI_DEVICE_FRAME_IDLE_TIMEOUT_MS } from "../services/connection-recovery";
import { bindSocketToWifi, type LanTcpSocket as TcpSocket } from "../services/wifi-interface";
import { emitTransportEvent } from "./transport-events";
import { decodeInfusionFrame, decodeInfusionLogFrame, INFUSION_PROFILE_ID } from "../protocol/infusion-protocol";
import { takeWifiRequestSequence } from "./wifi-request-sequence";
import {
  deviceResponseError,
  expectsLogResponse,
  traceLogRequest,
  traceLogResponse,
} from "./log-protocol-diagnostics";
import { matchPendingResponse } from "./response-matcher";
import { LogOperationQueue } from "./log-operation-queue";
import { ResponseTimeoutError, requestAfterWriteStarts, type BeforeRequestWrite } from "./request-write-lifecycle";
import {
  createWirelessHistoryExport,
  createWirelessHistoryPageReader,
  type HistoryExportFrameListener,
  type HistoryExportLink,
  type HistorySnapshotState,
  type WirelessHistoryExport,
  type WirelessHistoryPageReader,
} from "./history-export-transport";
import {
  activeTransportClose,
  beginTransportClose,
  type PendingTransportClose,
} from "./session-close";

interface PendingResponse {
  seq: number;
  expected: readonly FrameTypeValue[];
  resolve: (frame: CprFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WifiSession {
  endpoint: string;
  sessionId: string;
  socket: TcpSocket;
  parser: WifiEnvelopeParser;
  pending: PendingResponse[];
  seq: number;
  connected: boolean;
  watchdogTimer: ReturnType<typeof setTimeout> | null;
  pendingClose: PendingTransportClose | null;
  historyRequestId: number;
  /** Session-bound reader for batched list queries. */
  historyPageReader?: WirelessHistoryPageReader;
  /** Snapshot binding for the current TCP connection. */
  historySnapshot: HistorySnapshotState;
  profileId: number;
  logOperationQueue: LogOperationQueue;
  /** Sink for the single active history batch on this session. */
  historyExportListener: HistoryExportFrameListener | null;
}

const sessions = new Map<string, WifiSession>();
let lifecycleQueue: Promise<void> = Promise.resolve();
const RESPONSE_TIMEOUT_MS = 1_500;
const HELLO_RESPONSE_TIMEOUT_MS = 700;
const HELLO_ATTEMPTS = 3;
/**
 * 日志查询要走固件的 Task_Log 委托并扫 LittleFS 目录，固件自己按
 * `WDG_LOG_QUERY_GRACE_MS`（3 s）放宽看门狗，因此这类请求不能用通用超时，
 * 否则设备还在正常应答就被判失败。
 */
const LOG_QUERY_TIMEOUT_MS = 4_000;
const HISTORY_LIMIT_MAX = 200;
/** Must outlast one complete device-log request. */
const DEVICE_FRAME_IDLE_TIMEOUT_MS = WIFI_DEVICE_FRAME_IDLE_TIMEOUT_MS;

export function connectWifiDevice(
  host: string,
  port: number,
  pairingPin: string,
  profileId = CPR_PROFILE_ID,
): Promise<DeviceProfile> {
  return runLifecycle(() => connectWifiDeviceNow(host, port, pairingPin, profileId));
}

async function connectWifiDeviceNow(
  host: string,
  port: number,
  pairingPin: string,
  profileId: number,
): Promise<DeviceProfile> {
  if (!host || port < 1 || port > 65_535) throw new Error("Wi-Fi 地址无效");
  if (profileId !== CPR_PROFILE_ID && profileId !== INFUSION_PROFILE_ID && profileId !== INJECTION_PROFILE_ID) throw new Error("设备协议类型无效");
  if (!/^[0-9]{6}$/.test(pairingPin)) throw new Error("Wi-Fi 配对码格式不正确");
  const endpoint = `${host}:${port}`;
  await disconnectWifiDeviceNow(endpoint).catch(() => undefined);

  const socket = tcpSocketBudget.create(() => (
    Taro as unknown as { createTCPSocket(): TcpSocket }
  ).createTCPSocket());
  const session: WifiSession = {
    endpoint,
    sessionId: `wifi:${endpoint}`,
    socket,
    parser: new WifiEnvelopeParser(),
    pending: [],
    seq: 1,
    connected: false,
    watchdogTimer: null,
    pendingClose: null,
    historyRequestId: 0,
    historySnapshot: { binding: null },
    profileId,
    logOperationQueue: new LogOperationQueue(),
    historyExportListener: null,
  };
  sessions.set(endpoint, session);
  bindSocket(session);

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Wi-Fi 连接超时")), 3_000);
      socket.onConnect(() => {
        clearTimeout(timer);
        if (sessions.get(endpoint) !== session) {
          reject(new Error("Wi-Fi 连接已断开"));
          return;
        }
        session.connected = true;
        armWifiWatchdog(session);
        resolve();
      });
      socket.onError((error) => {
        clearTimeout(timer);
        reject(new Error(`无法连接 Wi-Fi 设备：${error.errMsg ?? "未知错误"}`));
      });
      // Pin the link to Wi-Fi so Android does not route telemetry over cellular.
      bindSocketToWifi(socket);
      socket.connect({ address: host, port, timeout: 3_000 });
    });
    const hello = await requestHello(session);
    const info = decodeHelloAckPayload(hello.payload, hello.profileId);
    // The device gates every telemetry session on the shared device PIN, so
    // authenticate before the caller starts a stream. Desktop: desktop_wifi.rs.
    const auth = await request(
      session,
      FrameType.AuthRequest,
      encodeUtf8(pairingPin),
      [FrameType.AuthResult],
    );
    decodeWifiAuthResult(auth.payload);
    return {
      sessionId: session.sessionId,
      transport: "wifi",
      address: endpoint,
      alias: info.productNumber ?? info.model,
      advertisedName: info.productNumber ?? info.model,
      protocolVersion: info.protocolVersion,
      profileId: info.profileId,
      firmware: info.firmware,
      productNumber: info.productNumber,
    };
  } catch (error) {
    await disconnectWifiDeviceNow(endpoint).catch(() => undefined);
    throw error;
  }
}

export function disconnectWifiDevice(endpoint: string): Promise<void> {
  return runLifecycle(() => disconnectWifiDeviceNow(endpoint));
}

async function disconnectWifiDeviceNow(endpoint: string): Promise<void> {
  const session = sessions.get(endpoint);
  sessions.delete(endpoint);
  if (!session) return;
  session.connected = false;
  clearWifiWatchdog(session);
  rejectPending(session, new Error("Wi-Fi 连接已断开"));
  session.socket.close();
}

function runLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const result = lifecycleQueue.then(operation, operation);
  lifecycleQueue = result.then(() => undefined, () => undefined);
  return result;
}

export async function startWifiStream(endpoint: string): Promise<void> {
  const session = requireSession(endpoint);
  await runLogOperation(session, () => command(session, FrameType.StartStream));
}

export async function stopWifiStream(endpoint: string): Promise<void> {
  const session = requireSession(endpoint);
  await runLogOperation(session, () => command(session, FrameType.StopStream));
}

export async function getWifiStatus(endpoint: string) {
  const session = requireSession(endpoint);
  const frame = await runLogOperation(session, () => request(session, FrameType.GetStatus, [], [FrameType.Status]));
  if (session.profileId === INJECTION_PROFILE_ID) {
    const decoded = decodeInjectionFrame({ profileId: frame.profileId, opcode: frame.frameType, payload: frame.payload });
    if (decoded?.kind !== "status") throw new Error("设备状态响应格式不正确");
    return null;
  }
  return decodeStatusPayload(frame.payload, session.sessionId);
}

export async function getWifiBattery(endpoint: string) {
  const session = requireSession(endpoint);
  const frame = await runLogOperation(session, () => request(session, FrameType.GetBattery, [], [FrameType.Battery]));
  return decodeBatteryPayload(frame.payload);
}

export async function getWifiUsageTime(endpoint: string) {
  const session = requireSession(endpoint);
  // Keep all pages in one session operation so another read cannot replace the snapshot.
  return runLogOperation(session, async () => {
    if (session.profileId !== CPR_PROFILE_ID) throw new Error("此设备不支持使用时长查询");
    const page0 = await request(session, FrameType.GetUsageTime, [0], [FrameType.UsageTime]);
    const first = decodeUsageTimePage(page0.payload, 0);
    const page1 = await request(session, FrameType.GetUsageTime, [1, first.token], [FrameType.UsageTime]);
    const second = decodeUsageTimePage(page1.payload, 1);
    const page2 = await request(session, FrameType.GetUsageTime, [2, first.token], [FrameType.UsageTime]);
    return combineUsageTimePages(first, second, decodeUsageTimePage(page2.payload, 2));
  });
}

const EMPTY_PAYLOAD = new Uint8Array(0);

export async function loadWifiHistory(endpoint: string, limit = 50): Promise<HistoricalLogRecord[]> {
  const session = requireSession(endpoint);
  return runLogOperation(session, async () => {
    const targetLimit = Math.min(limit, HISTORY_LIMIT_MAX);
    const logs: HistoricalLogRecord[] = [];
    let dayIndex = 0;
    let totalDays = 0xffff;
    while (logs.length < targetLimit && dayIndex < totalDays) {
      const day = await requestLogDay(session, dayIndex);
      totalDays = day.totalDays;
      if (!day.valid) break;
      for (let offset = 0; offset < day.recordCount && logs.length < targetLimit; offset += 1) {
        const index = day.recordCount - 1 - offset;
        const payload = new Uint8Array(8);
        payload.set(u32Le(day.dateYyyymmdd));
        payload.set(u32Le(index), 4);
        logs.push(await requestStoredLog(session, payload, day.dateYyyymmdd, index));
      }
      dayIndex += 1;
    }
    return logs;
  });
}

/**
 * Reads a filtered history page on the connected Wi-Fi device.
 * @param endpoint Connected device network address and port.
 * @param pageRequest Page position, filters and request identity.
 * @param canOpenSnapshot Checks whether a temporary snapshot can be opened without affecting a local export.
 * @returns A device history page and continuation cursor.
 * @throws If the device disconnects, the request is superseded or its history cannot be read.
 */
export async function loadWifiHistoryPage(
  endpoint: string,
  pageRequest: HistoryPageRequest,
  canOpenSnapshot: () => boolean,
): Promise<HistoryPage> {
  const session = requireSession(endpoint);
  session.historyRequestId = Math.max(session.historyRequestId, pageRequest.requestId);
  /** @returns Whether this exact session and page request are still active. */
  const isCurrent = () => session.connected && sessions.get(endpoint) === session &&
    session.historyRequestId === pageRequest.requestId;
  if (pageRequest.countOnly) {
    return runLogOperation(session, () => loadDeviceHistoryPage({ ...pageRequest, profileId: session.profileId }, {
      isCurrent,
      requestDay: (dayIndex) => requestLogDay(session, dayIndex),
    }));
  }
  const reader = session.historyPageReader ??= createWirelessHistoryPageReader(wifiHistoryLink(session));
  return reader.readPage(pageRequest, isCurrent, canOpenSnapshot);
}

/**
 * Reads one directory descriptor over Wi-Fi.
 * @param session Wi-Fi session whose log directory is queried.
 * @param dayIndex Zero-based directory position.
 * @returns The decoded directory descriptor.
 * @throws If the request fails or the device returns an invalid descriptor.
 */
async function requestLogDay(session: WifiSession, dayIndex: number) {
  const frame = await request(session, FrameType.LogDayRequest, u16Le(dayIndex), [FrameType.LogDay], LOG_QUERY_TIMEOUT_MS);
  return decodeLogDayPayload(frame.payload);
}

/**
 * Binds a wireless export reader to the current TCP session.
 * @param endpoint Connected device network address and port.
 * @returns A reader using the session's frame decoder and request queue.
 * @throws Error if the device is disconnected.
 */
export function createWifiHistoryExport(endpoint: string): WirelessHistoryExport {
  return createWirelessHistoryExport(wifiHistoryLink(requireSession(endpoint)));
}

/**
 * Provides the ordered requests and frame observer for a Wi-Fi history reader.
 * @param session The active TCP session to bind.
 * @returns Link operations bound to that exact session.
 */
function wifiHistoryLink(session: WifiSession): HistoryExportLink {
  return {
    profileId: session.profileId,
    snapshot: session.historySnapshot,
    isCurrent: () => session.connected && sessions.get(session.endpoint) === session,
    nextSeq: () => nextSeq(session),
    run: (operation) => runLogOperation(session, operation),
    request: (type, payload, expected, seq, beforeWrite) =>
      request(session, type, payload, [expected], LOG_QUERY_TIMEOUT_MS, seq, beforeWrite),
    write: async (frame, onStart) => {
      if (!session.connected) throw new Error("Wi-Fi 未连接");
      onStart();
      writeFrame(session, frame);
    },
    listen: (listener) => {
      session.historyExportListener = listener;
      return () => {
        if (session.historyExportListener === listener) session.historyExportListener = null;
      };
    },
  };
}

/** Profile 3 list records require both STORED_LOG and STORED_LOG_DETAIL. */
async function requestStoredLog(session: WifiSession, payload: Uint8Array, dateYyyymmdd: number, recordIndex: number) {
  const record = await request(session, FrameType.StoredLogRequest, payload, [FrameType.StoredLog], LOG_QUERY_TIMEOUT_MS);
  const detail = session.profileId === INJECTION_PROFILE_ID
    ? await request(session, FrameType.StoredLogDetailRequest, payload, [FrameType.StoredLogDetail], LOG_QUERY_TIMEOUT_MS)
    : undefined;
  return decodeStoredLogPayload(record.payload, dateYyyymmdd, recordIndex, session.profileId, detail?.payload);
}

export async function loadWifiLogStorage(endpoint: string): Promise<LogStorageInfo> {
  const session = requireSession(endpoint);
  return runLogOperation(session, async () => {
    const storageFrame = await request(
      session,
      FrameType.LogStorageRequest,
      EMPTY_PAYLOAD,
      [FrameType.LogStorage],
      LOG_QUERY_TIMEOUT_MS,
    );
    const storage = decodeLogStoragePayload(storageFrame.payload);
    if (session.profileId === INJECTION_PROFILE_ID) return { ...storage, moduleRecords: [] };
    const usageFrame = await request(
      session,
      FrameType.LogModuleUsageRequest,
      EMPTY_PAYLOAD,
      [FrameType.LogModuleUsage],
      LOG_QUERY_TIMEOUT_MS,
    );
    return {
      ...storage,
      moduleRecords: decodeLogModuleUsagePayload(usageFrame.payload, session.profileId),
    };
  });
}

function bindSocket(session: WifiSession): void {
  session.socket.onMessage(({ message }) => {
    for (const decoded of session.parser.push(message)) {
      // Disconnect/reconnect can reuse the endpoint while old callbacks drain.
      // Recheck each frame: a preceding log ACK may have terminated this socket.
      if (!session.connected || sessions.get(session.endpoint) !== session) return;
      if (decoded instanceof Error) {
        emitTransportEvent({ type: "error", sessionId: session.sessionId, message: `无法解析 Wi-Fi 数据：${decoded.message}` });
        continue;
      }
      dispatchFrame(session, decoded);
    }
  });
  session.socket.onClose(() => {
    if (!sessions.has(session.endpoint)) return;
    const closing = activeTransportClose(session.pendingClose);
    terminateWifiSession(
      session,
      closing?.message ?? "Wi-Fi 设备已断开",
      closing?.reason ?? "linkLost",
    );
  });
  session.socket.onError((error) => {
    terminateWifiSession(session, `Wi-Fi 连接已中断：${error.errMsg ?? "未知错误"}`, "linkLost");
  });
}

function dispatchFrame(session: WifiSession, generic: DeviceFrame): void {
  const frame = createCprFrame(generic.opcode as FrameTypeValue, generic.seq, generic.payload, generic.profileId);
  if (generic.profileId !== session.profileId) {
    traceLogResponse("Wi-Fi", frame, "profile-mismatch");
    return;
  }
  armWifiWatchdog(session);
  session.historyExportListener?.(frame);
  if (frame.frameType === FrameType.HistoryExportData || frame.frameType === FrameType.HistoryExportEnd) return;
  for (const pending of [...session.pending]) {
    const responseMatch = matchPendingResponse(
      session.profileId,
      pending.seq,
      pending.expected,
      frame,
    );
    if (expectsLogResponse(pending.expected) && responseMatch !== "sequence-mismatch") {
      traceLogResponse("Wi-Fi", frame, responseMatch);
    }
    if (responseMatch === "error") {
      settlePending(session, pending, deviceResponseError("Wi-Fi", frame));
    } else if (responseMatch === "expected") {
      settlePending(session, pending, frame);
    }
  }

  try {
    if (frame.profileId === INJECTION_PROFILE_ID) {
      const decoded = decodeInjectionFrame({ profileId: frame.profileId, opcode: frame.frameType, payload: frame.payload });
      if (decoded) emitTransportEvent({ type: "injection", sessionId: session.sessionId, payload: decoded });
      const log = decodeInjectionLogFrame({ profileId: frame.profileId, opcode: frame.frameType, payload: frame.payload }, session.sessionId);
      if (log) emitTransportEvent({ type: "log", payload: log });
      if (frame.frameType === FrameType.LogEvent) { writeFrame(session, createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId)); }
      if (frame.frameType === FrameType.SessionClosing) {
        const closing = decodeSessionClosing(frame.payload);
        session.pendingClose = beginTransportClose(closing.message, closing.reason);
        writeFrame(session, createCprFrame(FrameType.Ack, frame.seq, [], session.profileId));
      }
    } else if (frame.profileId === INFUSION_PROFILE_ID) {
      const decoded = decodeInfusionFrame(generic);
      if (decoded) emitTransportEvent({ type: "infusion", sessionId: session.sessionId, payload: decoded });
      const log = decodeInfusionLogFrame(generic, session.sessionId);
      if (log) emitTransportEvent({ type: "log", payload: log });
      if (frame.frameType === FrameType.LogEvent) {
        writeFrame(session, createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId));
      } else if (frame.frameType === FrameType.SessionClosing) {
        const closing = decodeSessionClosing(frame.payload);
        session.pendingClose = beginTransportClose(closing.message, closing.reason);
        writeFrame(session, createCprFrame(FrameType.Ack, frame.seq, [], session.profileId));
      }
    } else if (frame.frameType === FrameType.Status) {
      emitTransportEvent({ type: "status", payload: decodeStatusPayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.StreamSample) {
      emitTransportEvent({ type: "sample", payload: decodeStreamSamplePayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.Targets) {
      emitTransportEvent({ type: "targets", payload: decodeTargetsPayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.LogEvent) {
      emitTransportEvent({ type: "log", payload: decodeLogEventPayload(frame.payload, session.sessionId) });
      writeFrame(session, createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId));
    } else if (frame.frameType === FrameType.SessionClosing) {
      const closing = decodeSessionClosing(frame.payload);
      session.pendingClose = beginTransportClose(closing.message, closing.reason);
      writeFrame(session, createCprFrame(FrameType.Ack, frame.seq, [], session.profileId));
    }
  } catch (error) {
    emitTransportEvent({
      type: "error",
      sessionId: session.sessionId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

function armWifiWatchdog(session: WifiSession): void {
  clearWifiWatchdog(session);
  session.watchdogTimer = setTimeout(() => {
    if (!session.connected || sessions.get(session.endpoint) !== session) return;
    const closing = activeTransportClose(session.pendingClose);
    terminateWifiSession(
      session,
      closing?.message ?? "长时间未收到设备数据，Wi-Fi 连接已断开",
      closing?.reason ?? "linkLost",
    );
  }, DEVICE_FRAME_IDLE_TIMEOUT_MS);
}

function clearWifiWatchdog(session: WifiSession): void {
  if (session.watchdogTimer !== null) clearTimeout(session.watchdogTimer);
  session.watchdogTimer = null;
}

function terminateWifiSession(session: WifiSession, message: string, reason: string): void {
  if (sessions.get(session.endpoint) !== session) return;
  sessions.delete(session.endpoint);
  session.connected = false;
  clearWifiWatchdog(session);
  rejectPending(session, new Error(message));
  emitTransportEvent({ type: "disconnected", sessionId: session.sessionId, message, reason });
  session.socket.close();
}

async function command(session: WifiSession, type: FrameTypeValue): Promise<void> {
  const response = await request(session, type, [], [FrameType.Ack, FrameType.Nack]);
  if (response.frameType === FrameType.Nack) throw new Error("设备拒绝 Wi-Fi 命令");
}

// TCP can connect before firmware registers SocketSeed. Retry only the
// idempotent Hello on the same socket/sequence; preserve the parser's half-frame.
async function requestHello(session: WifiSession): Promise<CprFrame> {
  const seq = nextSeq(session);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await request(session, FrameType.Hello, [], [FrameType.HelloAck], HELLO_RESPONSE_TIMEOUT_MS, seq);
    } catch (error) {
      if (!(error instanceof ResponseTimeoutError) || attempt + 1 >= HELLO_ATTEMPTS) throw error;
    }
  }
}

/**
 * Sends a TCP command and waits for a matching response on the same session.
 * @param session The connection that owns the request and pending response.
 * @param type Command opcode.
 * @param payload Encoded command payload.
 * @param expected Allowed response opcodes.
 * @param timeoutMs Response deadline for this send.
 * @param seq Client sequence reserved for this request.
 * @param beforeWrite Optional cancellation binding before the socket write.
 * @returns The matching response or a rejected promise on failure.
 */
async function request(
  session: WifiSession,
  type: FrameTypeValue,
  payload: ArrayLike<number>,
  expected: readonly FrameTypeValue[],
  timeoutMs = RESPONSE_TIMEOUT_MS,
  seq = nextSeq(session),
  beforeWrite?: BeforeRequestWrite,
): Promise<CprFrame> {
  traceLogRequest("Wi-Fi", session.profileId, type, seq, payload, expected);
  return requestAfterWriteStarts(
    async (onStart) => {
      if (!session.connected) throw new Error("Wi-Fi 未连接");
      onStart();
      writeFrame(session, createCprFrame(type, seq, payload, session.profileId));
    },
    () => waitForResponse(session, seq, expected, timeoutMs),
    (error) => {
      const pending = session.pending.find((item) => item.seq === seq);
      if (pending) settlePending(session, pending, toError(error));
    },
    beforeWrite,
  );
}

function writeFrame(session: WifiSession, frame: CprFrame): void {
  if (!session.connected) throw new Error("Wi-Fi 未连接");
  const generic = createDeviceFrame(frame.profileId, frame.frameType, frame.seq, frame.payload);
  const envelope = encodeWifiEnvelope(encodeDeviceFrame(generic));
  const buffer = Uint8Array.from(envelope).buffer;
  try {
    session.socket.write(buffer);
  } catch (error) {
    terminateWifiSession(session, "Wi-Fi 连接已中断，请重新连接设备", "linkLost");
    throw toError(error);
  }
}

function waitForResponse(
  session: WifiSession,
  seq: number,
  expected: readonly FrameTypeValue[],
  timeoutMs = RESPONSE_TIMEOUT_MS,
): Promise<CprFrame> {
  return new Promise((resolve, reject) => {
    const pending: PendingResponse = {
      seq,
      expected,
      resolve,
      reject,
      timer: setTimeout(() => {
        session.pending = session.pending.filter((item) => item !== pending);
        reject(new ResponseTimeoutError("等待 Wi-Fi 响应超时"));
      }, timeoutMs),
    };
    session.pending.push(pending);
  });
}

function settlePending(session: WifiSession, pending: PendingResponse, result: CprFrame | Error): void {
  clearTimeout(pending.timer);
  session.pending = session.pending.filter((item) => item !== pending);
  if (result instanceof Error) pending.reject(result);
  else pending.resolve(result);
}

function runLogOperation<T>(session: WifiSession, operation: () => Promise<T>): Promise<T> {
  return session.logOperationQueue.run(async () => {
    if (!session.connected) throw new Error("Wi-Fi 设备会话不存在");
    return operation();
  });
}

function rejectPending(session: WifiSession, error: Error): void {
  for (const pending of session.pending) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  session.pending = [];
  session.historyExportListener?.(error);
  session.historyExportListener = null;
}

function requireSession(endpoint: string): WifiSession {
  const session = sessions.get(endpoint);
  if (!session?.connected) throw new Error("Wi-Fi 设备会话不存在");
  return session;
}

function nextSeq(session: WifiSession): number {
  const sequence = takeWifiRequestSequence(session.seq);
  session.seq = sequence.next;
  return sequence.seq;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
