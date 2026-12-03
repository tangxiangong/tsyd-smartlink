import { decodeInjectionLogFrame, decodeInjectionFrame, injectionModel, INJECTION_PROFILE_ID } from "../protocol/injection-protocol";
import {
  CPR_PROFILE_ID,
  CprFrameStreamDecoder,
  FrameType,
  createCprFrame,
  decodeAuthResult,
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
  encodeCprFrame,
  type CprFrame,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";
import { u16Le, u32Le } from "../protocol/device-protocol";
import { decodeUtf8, encodeUtf8 } from "../protocol/utf8";
import type {
  BleDevice,
  DeviceProfile,
  HistoricalLogRecord,
  HistoryPage,
  LogStorageInfo,
  WifiNetwork,
  WifiProvisionResult,
} from "../services/types";
import { loadDeviceHistoryPage, type HistoryPageRequest } from "../services/history-page";
import {
  BLE_DEVICE_FRAME_IDLE_TIMEOUT_MS,
  isExplicitBleInvalidPin,
} from "../services/connection-recovery";
import {
  deleteTrustedDevicePairingPin,
  loadTrustedDeviceCredentials,
  upsertTrustedDeviceCredential,
  type TrustedDeviceCredential,
} from "../services/trusted-device-store";
import { emitTransportEvent } from "./transport-events";
import { decodeInfusionFrame, decodeInfusionLogFrame, INFUSION_PROFILE_ID } from "../protocol/infusion-protocol";
import {
  activeTransportClose,
  beginTransportClose,
  type PendingTransportClose,
} from "./session-close";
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
  type HistoryExportLink,
  type HistorySnapshotState,
  type WirelessHistoryExport,
  type WirelessHistoryPageReader,
} from "./history-export-transport";

const SERVICE_UUID = "55535343-FE7D-4AE5-8FA9-9FAFD205E455";
const TX_UUID = "49535343-8841-43F4-A8D4-ECBE34729BB3";
const RX_UUID = "49535343-1E4D-4BD9-BA61-23C647249616";
const DEVICE_NAME_PREFIXES = ["通盛易达-", "TSYD-", "TS-"];
const SCAN_DURATION_MS = 2_000;
const RESPONSE_TIMEOUT_MS = 1_000;
const RESPONSE_RETRIES = 2;
/**
 * 日志查询要走固件的 Task_Log 委托并扫 LittleFS 目录，固件自己按
 * `WDG_LOG_QUERY_GRACE_MS`（3 s）放宽看门狗，因此这类请求不能用通用超时，
 * 否则设备还在正常应答就被判失败。固件答得出就答得出，重试只用来兜掉丢包。
 */
const LOG_QUERY_TIMEOUT_MS = 4_000;
const LOG_QUERY_RETRIES = 1;
const WIFI_OPERATION_TIMEOUT_MS = 35_000;
const WIFI_SSID_MAX_LEN = 20;
const WIFI_PASSWORD_MAX_LEN = 32;
const WIFI_CREDENTIAL_CHUNK_LEN = 11;
const BLE_WRITE_CHUNK_LEN = 20;
const HISTORY_LIMIT_MAX = 200;
/** Must outlast a complete two-attempt log query window. */
const DEVICE_FRAME_IDLE_TIMEOUT_MS = BLE_DEVICE_FRAME_IDLE_TIMEOUT_MS;
interface PendingResponse {
  seq: number;
  expected: readonly FrameTypeValue[];
  resolve: (frame: CprFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type FrameListener = (frame: CprFrame | Error) => void;

interface BleSession {
  deviceId: string;
  sessionId: string;
  alias: string;
  advertisedName: string;
  serviceId: string;
  txId: string;
  rxId: string;
  writeType: "write" | "writeNoResponse";
  /** Maximum characteristic value length for a single write on this connection. */
  writeCapacity: number;
  seq: number;
  decoder: CprFrameStreamDecoder;
  pending: PendingResponse[];
  frameListeners: Set<FrameListener>;
  writeQueue: Promise<void>;
  logOperationQueue: LogOperationQueue;
  active: boolean;
  telemetryWatchdogEnabled: boolean;
  watchdogTimer: ReturnType<typeof setTimeout> | null;
  pendingClose: PendingTransportClose | null;
  historyRequestId: number;
  /** Session-bound reader for batched list queries. */
  historyPageReader?: WirelessHistoryPageReader;
  /** Snapshot binding for the current Bluetooth connection. */
  historySnapshot: HistorySnapshotState;
  profileId: number;
}

const sessions = new Map<string, BleSession>();
let adapterOpen = false;
let listenersInstalled = false;

export class PairingPinRequiredError extends Error {
  constructor(message = "首次连接需要输入设备 PIN") {
    super(message);
    this.name = "PairingPinRequiredError";
  }
}

export async function scanBleDevices(): Promise<BleDevice[]> {
  await ensureAdapter();
  installListeners();
  const trusted = await loadTrustedDeviceCredentials();
  const lastConnectedId = [...trusted].sort((a, b) =>
    b.lastConnectedAt.localeCompare(a.lastConnectedAt),
  )[0]?.peripheralId;
  const found = new Map<string, BleDevice>();

  const onFound = (result: WechatMiniprogram.OnBluetoothDeviceFoundListenerResult) => {
    for (const raw of result.devices ?? []) {
      const rawName = raw.localName || raw.name || "";
      const advertisedName = configuredAdvertisingName(rawName);
      if (!advertisedName) continue;
      const record = trusted.find((item) => item.peripheralId === raw.deviceId);
      found.set(raw.deviceId, {
        peripheralId: raw.deviceId,
        advertisedName,
        alias: record?.alias,
        rssi: typeof raw.RSSI === "number" ? raw.RSSI : undefined,
        lastConnected: raw.deviceId === lastConnectedId,
        trusted: Boolean(record?.pairingPin),
      });
    }
  };

  wx.onBluetoothDeviceFound(onFound);
  try {
    // Android may suppress previously discovered devices across scans. Collect
    // fresh advertisements each time; `found` deduplicates them by device ID.
    await wx.startBluetoothDevicesDiscovery({ allowDuplicatesKey: true, interval: 0 });
    await delay(SCAN_DURATION_MS);
  } finally {
    wx.offBluetoothDeviceFound?.();
    await wx.stopBluetoothDevicesDiscovery().catch(() => undefined);
  }

  return [...found.values()].sort((left, right) =>
    Number(right.lastConnected) - Number(left.lastConnected) ||
    (right.rssi ?? -1000) - (left.rssi ?? -1000),
  );
}

/**
 * Opens a Bluetooth telemetry session. Stored trust is used or refreshed only
 * when the caller passes explicit consent.
 */
export async function connectBleDevice(
  device: BleDevice,
  alias: string,
  pairingPin?: string,
  rememberTrust = false,
): Promise<DeviceProfile> {
  return establishBleLink(device, alias, pairingPin, rememberTrust, true);
}

/**
 * Opens the short-lived BLE control link that carries Wi-Fi provisioning.
 *
 * Provisioning is not a Bluetooth pairing: it neither reads nor refreshes the
 * Bluetooth trusted-device store, so the caller must always supply the PIN and
 * a failed onboarding attempt cannot leave the device looking Bluetooth-trusted.
 */
export async function connectBleForWifiOnboarding(
  device: BleDevice,
  alias: string,
  pairingPin: string,
): Promise<DeviceProfile> {
  return establishBleLink(device, alias, pairingPin, false, false);
}

async function establishBleLink(
  device: BleDevice,
  alias: string,
  pairingPin: string | undefined,
  useTrustedStore: boolean,
  telemetryWatchdogEnabled: boolean,
): Promise<DeviceProfile> {
  let pinSource: "provided" | "encrypted";
  let resolvedPin: string;
  if (pairingPin) {
    validatePairingPin(pairingPin);
    resolvedPin = pairingPin;
    pinSource = "provided";
  } else if (!useTrustedStore) {
    throw new PairingPinRequiredError("当前连接需要输入设备 PIN");
  } else {
    const record = await trustedCredential(device.peripheralId);
    if (!record?.pairingPin) throw new PairingPinRequiredError("加密凭据尚未保存，请重新输入 PIN");
    try {
      validatePairingPin(record.pairingPin);
    } catch (error) {
      await deleteTrustedDevicePairingPin(device.peripheralId);
      throw new PairingPinRequiredError(`加密凭据无效，请重新输入 PIN：${errorMessage(error)}`);
    }
    resolvedPin = record.pairingPin;
    pinSource = "encrypted";
  }
  await ensureAdapter();
  installListeners();
  await disconnectBleDevice(device.peripheralId).catch(() => undefined);

  await withTimeout(
    wx.createBLEConnection({ deviceId: device.peripheralId, timeout: 8_000 }),
    8_500,
    "蓝牙链路连接超时，请确认设备蓝牙已开启",
  );
  try {
    await trySetMtu(device.peripheralId);
    const characteristics = await discoverCharacteristics(device.peripheralId);
    const mtu = await wx.getBLEMTU?.({ deviceId: device.peripheralId, writeType: characteristics.writeType })
      .catch(() => undefined);
    const session: BleSession = {
      deviceId: device.peripheralId,
      sessionId: `ble:${device.peripheralId}`,
      alias,
      advertisedName: device.advertisedName,
      ...characteristics,
      writeCapacity: mtu && Number.isInteger(mtu.mtu) && mtu.mtu >= 23 ? mtu.mtu - 3 : BLE_WRITE_CHUNK_LEN,
      seq: 1,
      profileId: infusionProfileForName(device.advertisedName),
      decoder: new CprFrameStreamDecoder(infusionProfileForName(device.advertisedName)),
      pending: [],
      frameListeners: new Set(),
      writeQueue: Promise.resolve(),
      logOperationQueue: new LogOperationQueue(),
      active: true,
      telemetryWatchdogEnabled,
      watchdogTimer: null,
      pendingClose: null,
      historyRequestId: 0,
      historySnapshot: { binding: null },
    };
    sessions.set(device.peripheralId, session);

    await withTimeout(
      wx.notifyBLECharacteristicValueChange({
        state: true,
        deviceId: session.deviceId,
        serviceId: session.serviceId,
        characteristicId: session.txId,
      }),
      8_000,
      "订阅蓝牙通知超时，请重新连接设备",
    );
    await delay(180);

    try {
      const auth = await request(
        session,
        FrameType.AuthRequest,
        encodeUtf8(resolvedPin),
        [FrameType.AuthResult],
        0,
      );
      decodeAuthResult(auth.payload);
    } catch (error) {
      if (pinSource === "encrypted" && isExplicitBleInvalidPin(error)) {
        await deleteTrustedDevicePairingPin(device.peripheralId).catch(() => undefined);
        throw new PairingPinRequiredError(`保存的加密凭据已失效，请重新输入 PIN：${errorMessage(error)}`);
      }
      throw error;
    }
    const hello = await request(session, FrameType.Hello, [], [FrameType.HelloAck]);
    const info = decodeHelloAckPayload(hello.payload, hello.profileId);
    armBleWatchdog(session);

    if (useTrustedStore) {
      await upsertTrustedDeviceCredential({
        peripheralId: device.peripheralId,
        advertisedName: device.advertisedName,
        alias,
        lastConnectedAt: new Date().toISOString(),
        pairingPin: resolvedPin,
      });
    }

    return {
      sessionId: session.sessionId,
      transport: "bluetooth",
      address: device.peripheralId,
      alias,
      advertisedName: info.productNumber ?? info.model,
      protocolVersion: info.protocolVersion,
      profileId: info.profileId,
      firmware: info.firmware,
      productNumber: info.productNumber,
    };
  } catch (error) {
    await disconnectBleDevice(device.peripheralId).catch(() => undefined);
    throw error;
  }
}

export async function startBleStream(peripheralId: string): Promise<void> {
  const session = requireSession(peripheralId);
  await runLogOperation(session, () => command(session, FrameType.StartStream));
}

export async function stopBleStream(peripheralId: string): Promise<void> {
  const session = requireSession(peripheralId);
  await runLogOperation(session, () => command(session, FrameType.StopStream));
}

export async function getBleStatus(peripheralId: string) {
  const session = requireSession(peripheralId);
  const frame = await runLogOperation(session, () => request(session, FrameType.GetStatus, [], [FrameType.Status]));
  if (session.profileId === INJECTION_PROFILE_ID) {
    const decoded = decodeInjectionFrame({ profileId: frame.profileId, opcode: frame.frameType, payload: frame.payload });
    if (decoded?.kind !== "status") throw new Error("设备状态响应格式不正确");
    return null;
  }
  return decodeStatusPayload(frame.payload, session.sessionId);
}

export async function getBleBattery(peripheralId: string) {
  const session = requireSession(peripheralId);
  const frame = await runLogOperation(session, () => request(session, FrameType.GetBattery, [], [FrameType.Battery]));
  return decodeBatteryPayload(frame.payload);
}

export async function getBleUsageTime(peripheralId: string) {
  const session = requireSession(peripheralId);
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

export async function disconnectBleDevice(peripheralId: string): Promise<void> {
  const session = sessions.get(peripheralId);
  sessions.delete(peripheralId);
  if (session) {
    session.active = false;
    clearBleWatchdog(session);
    rejectPending(session, new Error("蓝牙连接已断开"));
    rejectFrameListeners(session, new Error("蓝牙连接已断开"));
  }
  await wx.closeBLEConnection({ deviceId: peripheralId }).catch(() => undefined);
}

const EMPTY_PAYLOAD = new Uint8Array(0);

export async function loadBleHistory(
  peripheralId: string,
  limit = 50,
): Promise<HistoricalLogRecord[]> {
  const session = requireSession(peripheralId);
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
        payload.set(u32Le(day.dateYyyymmdd), 0);
        payload.set(u32Le(index), 4);
        logs.push(await requestStoredLog(session, payload, day.dateYyyymmdd, index));
      }
      dayIndex += 1;
    }
    return logs;
  });
}

/**
 * Reads a filtered history page on the connected Bluetooth device.
 * @param peripheralId Bluetooth device identifier.
 * @param pageRequest Page position, filters and request identity.
 * @param canOpenSnapshot Checks whether a temporary snapshot can be opened without affecting a local export.
 * @returns A device history page and continuation cursor.
 * @throws If the device disconnects, the request is superseded or its history cannot be read.
 */
export async function loadBleHistoryPage(
  peripheralId: string,
  pageRequest: HistoryPageRequest,
  canOpenSnapshot: () => boolean,
): Promise<HistoryPage> {
  const session = requireSession(peripheralId);
  session.historyRequestId = Math.max(session.historyRequestId, pageRequest.requestId);
  /** @returns Whether this exact session and page request are still active. */
  const isCurrent = () => session.active && sessions.get(peripheralId) === session &&
    session.historyRequestId === pageRequest.requestId;
  if (pageRequest.countOnly) {
    return runLogOperation(session, () => loadDeviceHistoryPage({ ...pageRequest, profileId: session.profileId }, {
      isCurrent,
      requestDay: (dayIndex) => requestLogDay(session, dayIndex),
    }));
  }
  const reader = session.historyPageReader ??= createWirelessHistoryPageReader(bleHistoryLink(session));
  return reader.readPage(pageRequest, isCurrent, canOpenSnapshot);
}

/**
 * Reads one directory descriptor over Bluetooth.
 * @param session Bluetooth session whose log directory is queried.
 * @param dayIndex Zero-based directory position.
 * @returns The decoded directory descriptor.
 * @throws If the request fails or the device returns an invalid descriptor.
 */
async function requestLogDay(session: BleSession, dayIndex: number) {
  const frame = await request(session, FrameType.LogDayRequest, u16Le(dayIndex), [FrameType.LogDay], RESPONSE_RETRIES, LOG_QUERY_TIMEOUT_MS);
  return decodeLogDayPayload(frame.payload);
}

/**
 * Binds a wireless export reader to the current Bluetooth session.
 * @param peripheralId The connected device's Bluetooth identifier.
 * @returns A reader using the session's frame decoder and request queue.
 * @throws Error if the device is disconnected.
 */
export function createBleHistoryExport(peripheralId: string): WirelessHistoryExport {
  return createWirelessHistoryExport(bleHistoryLink(requireSession(peripheralId)));
}

/**
 * Provides the ordered requests and frame observer for a Bluetooth history reader.
 * @param session The active Bluetooth session to bind.
 * @returns Link operations bound to that exact session.
 */
function bleHistoryLink(session: BleSession): HistoryExportLink {
  return {
    profileId: session.profileId,
    snapshot: session.historySnapshot,
    isCurrent: () => session.active && sessions.get(session.deviceId) === session,
    nextSeq: () => nextSeq(session),
    run: (operation) => runLogOperation(session, operation),
    request: (type, payload, expected, seq, beforeWrite) =>
      request(session, type, payload, [expected], 0, LOG_QUERY_TIMEOUT_MS, seq, beforeWrite),
    write: (frame, onStart) => enqueueWrite(session, encodeCprFrame(frame), onStart),
    listen: (listener) => {
      session.frameListeners.add(listener);
      return () => { session.frameListeners.delete(listener); };
    },
  };
}

/** Profile 3 list records require both STORED_LOG and STORED_LOG_DETAIL. */
async function requestStoredLog(session: BleSession, payload: Uint8Array, dateYyyymmdd: number, recordIndex: number) {
  const record = await request(session, FrameType.StoredLogRequest, payload, [FrameType.StoredLog], RESPONSE_RETRIES, LOG_QUERY_TIMEOUT_MS);
  const detail = session.profileId === INJECTION_PROFILE_ID
    ? await request(session, FrameType.StoredLogDetailRequest, payload, [FrameType.StoredLogDetail], RESPONSE_RETRIES, LOG_QUERY_TIMEOUT_MS)
    : undefined;
  return decodeStoredLogPayload(record.payload, dateYyyymmdd, recordIndex, session.profileId, detail?.payload);
}

export async function loadBleLogStorage(peripheralId: string): Promise<LogStorageInfo> {
  const session = requireSession(peripheralId);
  return runLogOperation(session, async () => {
    const storageFrame = await request(
      session,
      FrameType.LogStorageRequest,
      EMPTY_PAYLOAD,
      [FrameType.LogStorage],
      LOG_QUERY_RETRIES,
      LOG_QUERY_TIMEOUT_MS,
    );
    const storage = decodeLogStoragePayload(storageFrame.payload);
    if (session.profileId === INJECTION_PROFILE_ID) return { ...storage, moduleRecords: [] };
    const usageFrame = await request(
      session,
      FrameType.LogModuleUsageRequest,
      EMPTY_PAYLOAD,
      [FrameType.LogModuleUsage],
      LOG_QUERY_RETRIES,
      LOG_QUERY_TIMEOUT_MS,
    );
    return {
      ...storage,
      moduleRecords: decodeLogModuleUsagePayload(usageFrame.payload, session.profileId),
    };
  });
}

export async function scanWifiOverBle(peripheralId: string): Promise<WifiNetwork[]> {
  const session = requireSession(peripheralId);
  const seq = nextSeq(session);
  const payload: number[] = [];
  let received: boolean[] = [];
  let cancel: (error: Error) => void = () => undefined;
  const result = new Promise<WifiNetwork[]>((resolve, reject) => {
    const finish = (value: WifiNetwork[] | Error): void => {
      clearTimeout(timer);
      session.frameListeners.delete(listener);
      if (value instanceof Error) reject(value);
      else resolve(value);
    };
    const listener: FrameListener = (frame) => {
      if (frame instanceof Error) {
        finish(frame);
        return;
      }
      if (frame.seq !== seq) return;
      if (frame.frameType === FrameType.Error) {
        finish(new Error("设备返回 Wi-Fi 扫描错误帧"));
        return;
      }
      if (frame.frameType !== FrameType.WifiScanResult) return;
      try {
        const chunk = frame.payload;
        if (chunk.length < 3) throw new Error("设备返回的 Wi-Fi 扫描结果长度无效");
        if (chunk[0] !== 0) {
          throw new Error(`设备 Wi-Fi 扫描失败：0x${hex16(chunk[1] | (chunk[2] << 8))}`);
        }
        const totalLength = chunk[1];
        const offset = chunk[2];
        const data = chunk.slice(3);
        if (totalLength === 0 || offset > totalLength || data.length > totalLength - offset) {
          throw new Error("设备返回的 Wi-Fi 扫描分片无效");
        }
        if (payload.length === 0) {
          payload.length = totalLength;
          payload.fill(0);
          received = new Array(totalLength).fill(false);
        } else if (payload.length !== totalLength) {
          throw new Error("设备返回的 Wi-Fi 扫描总长度发生变化");
        }
        data.forEach((byte, index) => {
          payload[offset + index] = byte;
          received[offset + index] = true;
        });
        if (received.every(Boolean)) {
          finish(parseWifiScanPayload(Uint8Array.from(payload)));
        }
      } catch (error) {
        finish(toError(error));
      }
    };
    const timer = setTimeout(
      () => finish(new Error("等待设备 Wi-Fi 扫描完成超时")),
      WIFI_OPERATION_TIMEOUT_MS,
    );
    cancel = (error) => finish(error);
    session.frameListeners.add(listener);
  });

  try {
    await enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.WifiScanRequest, seq, [], session.profileId)));
    return await result;
  } catch (error) {
    cancel(toError(error));
    await result.catch(() => undefined);
    throw error;
  }
}

export async function provisionWifiOverBle(
  peripheralId: string,
  ssid: string,
  password: string,
): Promise<WifiProvisionResult> {
  const session = requireSession(peripheralId);
  const ssidBytes = encodeUtf8(ssid);
  const passwordBytes = encodeUtf8(password);
  if (!ssidBytes.length || ssidBytes.length > WIFI_SSID_MAX_LEN) {
    throw new Error(`Wi-Fi 名称长度必须为 1-${WIFI_SSID_MAX_LEN} 字节`);
  }
  if (passwordBytes.length > WIFI_PASSWORD_MAX_LEN) {
    throw new Error(`Wi-Fi 密码不能超过 ${WIFI_PASSWORD_MAX_LEN} 字节`);
  }

  await request(
    session,
    FrameType.WifiProvisionBegin,
    [ssidBytes.length, passwordBytes.length],
    [FrameType.Ack],
  );
  const credentials = concatBytes(ssidBytes, passwordBytes);
  for (let offset = 0; offset < credentials.length; offset += WIFI_CREDENTIAL_CHUNK_LEN) {
    const chunk = credentials.slice(offset, offset + WIFI_CREDENTIAL_CHUNK_LEN);
    await request(
      session,
      FrameType.WifiProvisionChunk,
      Uint8Array.of(offset, ...chunk),
      [FrameType.Ack],
    );
  }
  const result = await request(
    session,
    FrameType.WifiProvisionCommit,
    [],
    [FrameType.WifiProvisionResult],
    0,
    WIFI_OPERATION_TIMEOUT_MS,
  );
  return parseWifiProvisionResult(result.payload);
}

function installListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  wx.onBLECharacteristicValueChange((event) => {
    const session = sessions.get(event.deviceId);
    if (!session || !sameUuid(event.characteristicId, session.txId)) return;
    for (const decoded of session.decoder.push(event.value)) {
      if (decoded instanceof Error) {
        emitTransportEvent({ type: "error", sessionId: session.sessionId, message: `无法解码蓝牙帧：${decoded.message}` });
        continue;
      }
      dispatchFrame(session, decoded);
    }
  });
  wx.onBLEConnectionStateChange((event) => {
    if (event.connected) return;
    const session = sessions.get(event.deviceId);
    if (!session) return;
    const closing = activeTransportClose(session.pendingClose);
    terminateBleSession(
      session,
      closing?.message ?? "蓝牙设备已断开",
      closing?.reason ?? "linkLost",
    );
  });
}

function dispatchFrame(session: BleSession, frame: CprFrame): void {
  armBleWatchdog(session);
  for (const listener of [...session.frameListeners]) listener(frame);
  if (frame.frameType === FrameType.HistoryExportData || frame.frameType === FrameType.HistoryExportEnd) return;
  for (const pending of [...session.pending]) {
    const responseMatch = matchPendingResponse(
      session.profileId,
      pending.seq,
      pending.expected,
      frame,
    );
    if (expectsLogResponse(pending.expected) && responseMatch !== "sequence-mismatch") {
      traceLogResponse("BLE", frame, responseMatch);
    }
    if (responseMatch === "error") {
      settlePending(session, pending, deviceResponseError("BLE", frame));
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
      if (frame.frameType === FrameType.LogEvent) { void enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId))).catch(() => undefined); }
      if (frame.frameType === FrameType.SessionClosing) {
        const closing = decodeSessionClosing(frame.payload);
        session.pendingClose = beginTransportClose(closing.message, closing.reason);
        void enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.Ack, frame.seq, [], session.profileId))).catch(() => undefined);
      }
    } else if (frame.profileId === INFUSION_PROFILE_ID) {
      const decoded = decodeInfusionFrame({
        profileId: frame.profileId,
        opcode: frame.frameType,
        seq: frame.seq,
        payload: frame.payload,
      });
      if (decoded) emitTransportEvent({ type: "infusion", sessionId: session.sessionId, payload: decoded });
      const log = decodeInfusionLogFrame({ profileId: frame.profileId, opcode: frame.frameType, seq: frame.seq, payload: frame.payload }, session.sessionId);
      if (log) emitTransportEvent({ type: "log", payload: log });
      if (frame.frameType === FrameType.LogEvent) {
        void enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId))).catch(() => undefined);
      } else if (frame.frameType === FrameType.SessionClosing) {
        const closing = decodeSessionClosing(frame.payload);
        session.pendingClose = beginTransportClose(closing.message, closing.reason);
        void enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.Ack, frame.seq, [], session.profileId))).catch(() => undefined);
      }
    } else if (frame.frameType === FrameType.Status) {
      emitTransportEvent({ type: "status", payload: decodeStatusPayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.StreamSample) {
      emitTransportEvent({ type: "sample", payload: decodeStreamSamplePayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.Targets) {
      emitTransportEvent({ type: "targets", payload: decodeTargetsPayload(frame.payload, session.sessionId) });
    } else if (frame.frameType === FrameType.LogEvent) {
      emitTransportEvent({ type: "log", payload: decodeLogEventPayload(frame.payload, session.sessionId) });
      void enqueueWrite(session, encodeCprFrame(createCprFrame(FrameType.LogAck, frame.seq, [], session.profileId)))
        .catch((error) => {
          emitTransportEvent({
            type: "error",
            sessionId: session.sessionId,
            message: `无法确认设备日志：${toError(error).message}`,
          });
        });
    } else if (frame.frameType === FrameType.SessionClosing) {
      const closing = decodeSessionClosing(frame.payload);
      session.pendingClose = beginTransportClose(closing.message, closing.reason);
      void enqueueWrite(
        session,
        encodeCprFrame(createCprFrame(FrameType.Ack, frame.seq, [], session.profileId)),
      ).catch(() => undefined);
    }
  } catch (error) {
    emitTransportEvent({
      type: "error",
      sessionId: session.sessionId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

function armBleWatchdog(session: BleSession): void {
  clearBleWatchdog(session);
  if (!session.telemetryWatchdogEnabled) return;
  session.watchdogTimer = setTimeout(() => {
    if (!session.active || sessions.get(session.deviceId) !== session) return;
    const closing = activeTransportClose(session.pendingClose);
    terminateBleSession(
      session,
      closing?.message ?? "长时间未收到设备数据，蓝牙连接已断开",
      closing?.reason ?? "linkLost",
    );
  }, DEVICE_FRAME_IDLE_TIMEOUT_MS);
}

function clearBleWatchdog(session: BleSession): void {
  if (session.watchdogTimer !== null) clearTimeout(session.watchdogTimer);
  session.watchdogTimer = null;
}

function terminateBleSession(session: BleSession, message: string, reason: string): void {
  if (sessions.get(session.deviceId) !== session) return;
  sessions.delete(session.deviceId);
  session.active = false;
  clearBleWatchdog(session);
  rejectPending(session, new Error(message));
  rejectFrameListeners(session, new Error(message));
  emitTransportEvent({ type: "disconnected", sessionId: session.sessionId, message, reason });
  void wx.closeBLEConnection({ deviceId: session.deviceId }).catch(() => undefined);
}

async function command(session: BleSession, frameType: FrameTypeValue): Promise<void> {
  const response = await request(session, frameType, [], [FrameType.Ack, FrameType.Nack]);
  if (response.frameType === FrameType.Nack) throw new Error("设备拒绝蓝牙命令");
}

/**
 * Sends a BLE command and waits for a matching response on the same session.
 * @param session The connection that owns the request and pending response.
 * @param frameType Command opcode.
 * @param payload Encoded command payload.
 * @param expected Allowed response opcodes.
 * @param retries Number of repeated requests permitted by this caller.
 * @param timeoutMs Response deadline for each send.
 * @param seq Client sequence reserved for this request and its retries.
 * @param beforeWrite Optional cancellation binding before the first byte leaves the queue.
 * @returns The matching response or a rejected promise on failure.
 */
async function request(
  session: BleSession,
  frameType: FrameTypeValue,
  payload: ArrayLike<number>,
  expected: readonly FrameTypeValue[],
  retries = RESPONSE_RETRIES,
  timeoutMs = RESPONSE_TIMEOUT_MS,
  seq = nextSeq(session),
  beforeWrite?: BeforeRequestWrite,
): Promise<CprFrame> {
  const encoded = encodeCprFrame(createCprFrame(frameType, seq, payload, session.profileId));
  traceLogRequest("BLE", session.profileId, frameType, seq, payload, expected);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await requestAfterWriteStarts(
        (onStart) => enqueueWrite(session, encoded, onStart),
        () => waitForResponse(session, seq, expected, timeoutMs),
        (error) => {
          const pending = session.pending.find((item) => item.seq === seq);
          if (pending) settlePending(session, pending, toError(error));
        },
        beforeWrite,
      );
    } catch (error) {
      if (attempt === retries) throw error;
    }
  }
  throw new Error("等待蓝牙响应失败");
}

function infusionProfileForName(advertisedName: string): number {
  if (injectionModel(advertisedName)) return INJECTION_PROFILE_ID;
  const normalized = advertisedName.trim().toUpperCase();
  return normalized.startsWith("TS-1003A") || normalized.startsWith("TS-1003B")
    ? INFUSION_PROFILE_ID
    : CPR_PROFILE_ID;
}

function waitForResponse(
  session: BleSession,
  seq: number,
  expected: readonly FrameTypeValue[],
  timeoutMs: number,
): Promise<CprFrame> {
  return new Promise((resolve, reject) => {
    const pending: PendingResponse = {
      seq,
      expected,
      resolve,
      reject,
      timer: setTimeout(() => {
        session.pending = session.pending.filter((item) => item !== pending);
        reject(new ResponseTimeoutError(`等待蓝牙响应超时：seq=${seq}`));
      }, timeoutMs),
    };
    session.pending.push(pending);
  });
}

function settlePending(session: BleSession, pending: PendingResponse, result: CprFrame | Error): void {
  clearTimeout(pending.timer);
  session.pending = session.pending.filter((item) => item !== pending);
  if (result instanceof Error) pending.reject(result);
  else pending.resolve(result);
}

function rejectPending(session: BleSession, error: Error): void {
  for (const pending of session.pending) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
  session.pending = [];
}

function rejectFrameListeners(session: BleSession, error: Error): void {
  for (const listener of [...session.frameListeners]) listener(error);
  session.frameListeners.clear();
}

function enqueueWrite(session: BleSession, bytes: Uint8Array, onStart?: () => void): Promise<void> {
  const next = session.writeQueue.catch(() => undefined).then(async () => {
    if (!session.active) throw new Error("蓝牙设备未连接");
    onStart?.();
    for (let offset = 0; offset < bytes.length; offset += session.writeCapacity) {
      const value = Uint8Array.from(bytes.slice(offset, offset + session.writeCapacity)).buffer;
      await wx.writeBLECharacteristicValue({
        deviceId: session.deviceId,
        serviceId: session.serviceId,
        characteristicId: session.rxId,
        value,
        ...(session.writeType === "writeNoResponse" ? { writeType: "writeNoResponse" as const } : {}),
      });
    }
  });
  session.writeQueue = next;
  return next;
}

function runLogOperation<T>(session: BleSession, operation: () => Promise<T>): Promise<T> {
  return session.logOperationQueue.run(async () => {
    if (!session.active) throw new Error("蓝牙设备未连接");
    return operation();
  });
}

async function ensureAdapter(): Promise<void> {
  if (adapterOpen) return;
  try {
    await wx.openBluetoothAdapter();
    adapterOpen = true;
  } catch (error) {
    const detail = typeof error === "object" && error !== null && "errMsg" in error && typeof error.errMsg === "string"
      ? error.errMsg
      : "";
    if (detail.includes("already opened")) {
      adapterOpen = true;
      return;
    }
    throw new Error(bluetoothErrorMessage(error));
  }
}

async function trySetMtu(deviceId: string): Promise<void> {
  if (!wx.setBLEMTU) return;
  await wx.setBLEMTU({ deviceId, mtu: 64 }).catch(() => undefined);
}

async function discoverCharacteristics(deviceId: string): Promise<Pick<BleSession, "serviceId" | "txId" | "rxId" | "writeType">> {
  const services = await wx.getBLEDeviceServices({ deviceId });
  const service = services.services.find((item) => sameUuid(item.uuid, SERVICE_UUID));
  if (!service) throw new Error("蓝牙设备未提供透明传输服务");
  const result = await wx.getBLEDeviceCharacteristics({ deviceId, serviceId: service.uuid });
  const tx = result.characteristics.find(
    (item) => sameUuid(item.uuid, TX_UUID) && (item.properties.notify || item.properties.indicate),
  );
  if (!tx) throw new Error("蓝牙设备未提供透明传输通知特征");
  const rx = result.characteristics.find((item) => sameUuid(item.uuid, RX_UUID));
  if (!rx) throw new Error("蓝牙设备未提供透明传输写入特征");
  const writeType = rx.properties.write ? "write" : rx.properties.writeNoResponse ? "writeNoResponse" : null;
  if (!writeType) throw new Error("蓝牙透明传输 RX 特征不支持写入");
  return { serviceId: service.uuid, txId: tx.uuid, rxId: rx.uuid, writeType };
}

function parseWifiScanPayload(payload: Uint8Array): WifiNetwork[] {
  const networks: WifiNetwork[] = [];
  let offset = 0;
  while (offset < payload.length) {
    const ssidLength = payload[offset];
    const end = offset + 1 + ssidLength + 3;
    if (ssidLength === 0 || end > payload.length) throw new Error("设备返回的 Wi-Fi 扫描列表无效");
    const ssid = decodeUtf8(payload.slice(offset + 1, offset + 1 + ssidLength));
    networks.push({
      ssid,
      rssi: (payload[offset + 1 + ssidLength] << 24) >> 24,
      channel: payload[offset + 2 + ssidLength],
      security: payload[offset + 3 + ssidLength],
    });
    offset = end;
  }
  return networks;
}

function parseWifiProvisionResult(payload: Uint8Array): WifiProvisionResult {
  if (payload.length !== 9) throw new Error("设备返回的 Wi-Fi 配网结果长度无效");
  if (payload[0] !== 0) throw new Error(`设备 Wi-Fi 配网失败：0x${hex16(payload[1] | (payload[2] << 8))}`);
  const host = `${payload[3]}.${payload[4]}.${payload[5]}.${payload[6]}`;
  const port = payload[7] | (payload[8] << 8);
  if (host === "0.0.0.0" || port === 0) throw new Error("设备未返回有效的 Wi-Fi 地址");
  return { host, port };
}

function requireSession(peripheralId: string): BleSession {
  const session = sessions.get(peripheralId);
  if (!session?.active) throw new Error("蓝牙设备会话不存在");
  return session;
}

function nextSeq(session: BleSession): number {
  const value = session.seq;
  session.seq = (session.seq + 1) & 0xff;
  if (session.seq === 0) session.seq = 1;
  return value;
}

function configuredAdvertisingName(name: string): string | null {
  return DEVICE_NAME_PREFIXES.some((prefix) => name.startsWith(prefix)) ? name : null;
}

function validatePairingPin(pin: string): void {
  if (!/^[0-9]{6}$/.test(pin)) throw new Error("蓝牙配对码格式不正确");
}

async function trustedCredential(
  peripheralId: string,
): Promise<TrustedDeviceCredential | undefined> {
  return (await loadTrustedDeviceCredentials())
    .find((record) => record.peripheralId === peripheralId);
}

function sameUuid(left: string, right: string): boolean {
  return left.replace(/-/g, "").toLowerCase() === right.replace(/-/g, "").toLowerCase();
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.length + right.length);
  out.set(left);
  out.set(right, left.length);
  return out;
}

function hex16(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}

function bluetoothErrorMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null && "errCode" in error ? Number(error.errCode) : 0;
  const detail = typeof error === "object" && error !== null && "errMsg" in error && typeof error.errMsg === "string"
    ? error.errMsg
    : error instanceof Error
      ? error.message
      : "";
  if (code === 10001) return "手机蓝牙不可用，请开启蓝牙后重试";
  if (code === 10000) return "蓝牙适配器未初始化";
  if (code === 10006) return "蓝牙设备已断开";
  if (detail.includes("not support")) return "微信开发者工具不支持蓝牙扫描，请使用真机";
  return detail || "蓝牙扫描不可用，请检查系统蓝牙权限";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
