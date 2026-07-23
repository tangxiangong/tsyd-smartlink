import {
  FrameType,
  TRANSPARENT_RX_UUID,
  TRANSPARENT_SERVICE_UUID,
  TRANSPARENT_TX_UUID,
  appendFrameBytes,
  decodeHelloAckPayload,
  decodeLogDayPayload,
  decodeStoredLogPayload,
  encodeFrame,
} from "./ble-protocol";
import type { BleFrame } from "./ble-protocol";
import { handleBleFrame, mergeHistoricalLogs, setConnected, setDisconnected, setDiscoveredDevices, setFailed } from "./device-store";
import type { BleDevice, ConnectedDevice, MachineLog } from "./types";

interface TransparentCharacteristics {
  serviceId: string;
  txCharacteristicId: string;
  rxCharacteristicId: string;
}

interface BleSession {
  deviceId: string;
  alias: string;
  characteristics: TransparentCharacteristics;
  seq: number;
  receiveBuffer: Uint8Array;
  writeQueue: Promise<void>;
  pendingResponses: PendingResponse[];
  active: boolean;
}

interface PendingResponse {
  seq: number;
  types: FrameType[];
  resolve: (frame: BleFrame) => void;
  reject: (error: Error) => void;
  timer: number;
}

const DEVICE_NAME_HINTS = ["MCC-CPR", "TSYD", "CPR"];
const NOTIFY_WRITE_DELAY_MS = 180;
const HISTORY_LOG_LIMIT = 200;

let session: BleSession | null = null;
let adapterOpened = false;
let discoveryTimer: number | null = null;

export async function scanBleDevices(): Promise<BleDevice[]> {
  await ensureAdapter();
  const found = new Map<string, BleDevice>();

  const onFound = (res: WechatMiniprogram.OnBluetoothDeviceFoundCallbackResult) => {
    for (const raw of res.devices ?? []) {
      const advertisedName = raw.name || raw.localName || "";
      if (!allowedDeviceName(advertisedName)) continue;
      found.set(raw.deviceId, {
        deviceId: raw.deviceId,
        advertisedName,
        alias: advertisedName || "MCC-CPR",
        rssi: typeof raw.RSSI === "number" ? raw.RSSI : null,
        lastConnected: false,
      });
    }
    setDiscoveredDevices(Array.from(found.values()).sort(compareBySignal));
  };

  wx.onBluetoothDeviceFound(onFound);
  try {
    await wx.startBluetoothDevicesDiscovery({
      allowDuplicatesKey: false,
      interval: 0,
    });
    await delay(4500);
  } finally {
    if (wx.offBluetoothDeviceFound) {
      wx.offBluetoothDeviceFound(onFound);
    }
    await stopDiscovery();
  }

  const devices = Array.from(found.values()).sort(compareBySignal);
  setDiscoveredDevices(devices);
  return devices;
}

export async function connectBleDevice(device: BleDevice): Promise<ConnectedDevice> {
  await ensureAdapter();
  await stopDiscovery();
  await disconnectBleDevice(false);

  let connectionOpened = false;
  try {
    await wx.createBLEConnection({ deviceId: device.deviceId, timeout: 10000 });
    connectionOpened = true;
    await trySetMtu(device.deviceId);
    const characteristics = await discoverTransparentCharacteristics(device.deviceId);

    session = {
      deviceId: device.deviceId,
      alias: device.alias,
      characteristics,
      seq: 0,
      receiveBuffer: new Uint8Array(),
      writeQueue: Promise.resolve(),
      pendingResponses: [],
      active: true,
    };

    removeBleListeners();
    wx.onBLECharacteristicValueChange(onCharacteristicValueChange);
    wx.onBLEConnectionStateChange(onConnectionStateChange);

    await wx.notifyBLECharacteristicValueChange({
      state: true,
      deviceId: device.deviceId,
      serviceId: characteristics.serviceId,
      characteristicId: characteristics.txCharacteristicId,
    });
    await delay(NOTIFY_WRITE_DELAY_MS);

    const helloAck = await sendCommandAndWait(FrameType.Hello, [FrameType.HelloAck], session);
    await sendCommandAndWait(FrameType.StartStream, [FrameType.Ack], session);
    await sendCommandAndWait(FrameType.GetStatus, [FrameType.Status], session);
    const identity = decodeHelloAckPayload(helloAck.payload);

    const connected: ConnectedDevice = {
      deviceId: device.deviceId,
      alias: device.alias,
      advertisedName: device.advertisedName,
      protocolVersion: identity.protocolVersion,
      modelId: identity.modelId,
      firmware: identity.firmware,
    };
    setConnected(connected);
    const historySession = session;
    void loadStoredHistory(historySession).catch((error) => {
      if (historySession.active) {
        console.warn("读取设备历史日志失败", error);
      }
    });
    return connected;
  } catch (error) {
    if (session?.deviceId === device.deviceId) {
      await disconnectBleDevice(false);
    } else if (connectionOpened) {
      await closeConnectionQuietly(device.deviceId);
    }
    throw error;
  }
}

export async function disconnectBleDevice(updateState = true): Promise<void> {
  const current = session;
  session = null;
  if (current) {
    try {
      await writeCommand(FrameType.StopStream, current);
    } catch {
      // The device may already be gone; close below releases the WeChat BLE connection.
    }
    current.active = false;
    try {
      await wx.closeBLEConnection({ deviceId: current.deviceId });
    } catch {
      // closeBLEConnection reports 10006 after an external disconnect.
    }
    rejectAllPendingResponses(current, new Error("蓝牙连接已断开"));
  }
  removeBleListeners();
  if (updateState) {
    setDisconnected();
  }
}

export async function writeCommand(type: FrameType, target = session): Promise<void> {
  if (!target?.active) {
    throw new Error("蓝牙未连接");
  }
  const seq = nextSeq(target);
  const frame = encodeFrame(type, seq, []);
  await enqueueWrite(target, frame);
}

async function sendCommandAndWait(
  type: FrameType,
  expectedTypes: FrameType[],
  target: BleSession,
  payload: ArrayLike<number> = [],
): Promise<BleFrame> {
  if (!target.active) {
    throw new Error("蓝牙未连接");
  }
  const seq = nextSeq(target);
  const response = waitForResponse(target, seq, expectedTypes);
  void response.catch(() => undefined);
  await enqueueWrite(target, encodeFrame(type, seq, payload));
  return response;
}

async function loadStoredHistory(target: BleSession) {
  const logs: MachineLog[] = [];
  let dayIndex = 0;
  let totalDays = Number.MAX_SAFE_INTEGER;

  while (logs.length < HISTORY_LOG_LIMIT && dayIndex < totalDays) {
    const dayFrame = await sendCommandAndWait(
      FrameType.LogDayRequest,
      [FrameType.LogDay],
      target,
      u16Le(dayIndex),
    );
    const day = decodeLogDayPayload(dayFrame.payload);
    totalDays = day.totalDays;
    if (!day.valid) break;

    for (let recordIndex = day.recordCount - 1; recordIndex >= 0; recordIndex -= 1) {
      if (logs.length >= HISTORY_LOG_LIMIT) break;
      const request = new Uint8Array(8);
      request.set(u32Le(day.dateYyyymmdd), 0);
      request.set(u32Le(recordIndex), 4);
      const recordFrame = await sendCommandAndWait(
        FrameType.StoredLogRequest,
        [FrameType.StoredLog],
        target,
        request,
      );
      const record = decodeStoredLogPayload(recordFrame.payload);
      logs.push(storedMachineLog(day.dateYyyymmdd, recordIndex, record));
    }
    dayIndex += 1;
  }

  mergeHistoricalLogs(logs);
}

async function ensureAdapter() {
  if (adapterOpened) return;

  try {
    await wx.openBluetoothAdapter();
    adapterOpened = true;
  } catch (error) {
    adapterOpened = true;
    throw new Error(bluetoothErrorMessage(error));
  }
}

async function discoverTransparentCharacteristics(deviceId: string): Promise<TransparentCharacteristics> {
  const servicesResult = await wx.getBLEDeviceServices({ deviceId });
  const service = servicesResult.services.find((item) => sameUuid(item.uuid, TRANSPARENT_SERVICE_UUID));
  if (!service) {
    throw new Error("设备未提供透明传输服务");
  }

  const characteristicsResult = await wx.getBLEDeviceCharacteristics({
    deviceId,
    serviceId: service.uuid,
  });
  const tx = characteristicsResult.characteristics.find(
    (item) => sameUuid(item.uuid, TRANSPARENT_TX_UUID) && (item.properties.notify || item.properties.indicate),
  );
  const rx = characteristicsResult.characteristics.find(
    (item) => sameUuid(item.uuid, TRANSPARENT_RX_UUID) && (item.properties.write || item.properties.writeNoResponse),
  );
  if (!tx) {
    throw new Error("设备未提供透明传输通知特征");
  }
  if (!rx) {
    throw new Error("设备未提供透明传输写入特征");
  }

  return {
    serviceId: service.uuid,
    txCharacteristicId: tx.uuid,
    rxCharacteristicId: rx.uuid,
  };
}

async function enqueueWrite(target: BleSession, bytes: Uint8Array): Promise<void> {
  target.writeQueue = target.writeQueue.then(async () => {
    const chunks = splitWriteChunks(bytes);
    for (const chunk of chunks) {
      await wx.writeBLECharacteristicValue({
        deviceId: target.deviceId,
        serviceId: target.characteristics.serviceId,
        characteristicId: target.characteristics.rxCharacteristicId,
        value: chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength),
      });
      await delay(30);
    }
  });
  return target.writeQueue;
}

function onCharacteristicValueChange(res: WechatMiniprogram.OnBLECharacteristicValueChangeCallbackResult) {
  const current = session;
  if (!current || res.deviceId !== current.deviceId) return;
  if (!sameUuid(res.characteristicId, current.characteristics.txCharacteristicId)) return;

  try {
    const result = appendFrameBytes(current.receiveBuffer, res.value);
    current.receiveBuffer = result.remaining;
    for (const frame of result.frames) {
      if (frame.type === FrameType.Error) {
        rejectPendingResponse(current, frame.seq, new Error("设备返回蓝牙错误帧"));
        continue;
      }
      handleBleFrame(frame);
      resolvePendingResponse(current, frame);
      if (frame.type === FrameType.LogEvent) {
        void enqueueWrite(current, encodeFrame(FrameType.LogAck, frame.seq, []));
      }
    }
  } catch (error) {
    setFailed(error instanceof Error ? error.message : String(error));
  }
}

function waitForResponse(target: BleSession, seq: number, types: FrameType[]): Promise<BleFrame> {
  return new Promise((resolve, reject) => {
    const pending: PendingResponse = {
      seq,
      types,
      resolve,
      reject,
      timer: setTimeout(() => {
        target.pendingResponses = target.pendingResponses.filter((item) => item !== pending);
        reject(new Error("蓝牙响应超时"));
      }, 2500),
    };
    target.pendingResponses.push(pending);
  });
}

function resolvePendingResponse(target: BleSession, frame: BleFrame) {
  const pending = target.pendingResponses.find((item) => item.seq === frame.seq && item.types.includes(frame.type));
  if (!pending) return;
  clearTimeout(pending.timer);
  target.pendingResponses = target.pendingResponses.filter((item) => item !== pending);
  pending.resolve(frame);
}

function rejectPendingResponse(target: BleSession, seq: number, error: Error) {
  const pending = target.pendingResponses.find((item) => item.seq === seq);
  if (!pending) return;
  clearTimeout(pending.timer);
  target.pendingResponses = target.pendingResponses.filter((item) => item !== pending);
  pending.reject(error);
}

function rejectAllPendingResponses(target: BleSession, error: Error) {
  const pendingResponses = target.pendingResponses;
  target.pendingResponses = [];
  for (const pending of pendingResponses) {
    clearTimeout(pending.timer);
    pending.reject(error);
  }
}

function onConnectionStateChange(res: WechatMiniprogram.OnBLEConnectionStateChangeCallbackResult) {
  const current = session;
  if (!current || res.deviceId !== current.deviceId) return;
  if (!res.connected) {
    current.active = false;
    session = null;
    rejectAllPendingResponses(current, new Error("蓝牙连接已断开"));
    removeBleListeners();
    setDisconnected("蓝牙连接已断开");
  }
}

async function closeConnectionQuietly(deviceId: string) {
  try {
    await wx.closeBLEConnection({ deviceId });
  } catch {
    // The connection may already have failed or been closed by the platform.
  }
}

function removeBleListeners() {
  if (wx.offBLECharacteristicValueChange) {
    wx.offBLECharacteristicValueChange(onCharacteristicValueChange);
  }
  if (wx.offBLEConnectionStateChange) {
    wx.offBLEConnectionStateChange(onConnectionStateChange);
  }
}

async function trySetMtu(deviceId: string) {
  if (!wx.setBLEMTU) return;
  try {
    await wx.setBLEMTU({ deviceId, mtu: 128 });
  } catch {
    // setBLEMTU is Android-only and optional; 20-byte writes remain supported.
  }
}

async function stopDiscovery() {
  if (discoveryTimer !== null) {
    clearTimeout(discoveryTimer);
    discoveryTimer = null;
  }
  try {
    await wx.stopBluetoothDevicesDiscovery();
  } catch {
    // Stopping an idle discovery session may fail on some clients.
  }
}

function splitWriteChunks(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += 20) {
    chunks.push(bytes.slice(offset, offset + 20));
  }
  return chunks;
}

function nextSeq(target: BleSession): number {
  target.seq = (target.seq + 1) & 0xff;
  return target.seq;
}

function storedMachineLog(
  dateYyyymmdd: number,
  recordIndex: number,
  record: ReturnType<typeof decodeStoredLogPayload>,
): MachineLog {
  const date = storedDate(dateYyyymmdd);
  const time = storedTime(dateYyyymmdd, record.timestampSec);
  const code = hex16(record.code);
  return {
    id: `stored-${dateYyyymmdd}-${recordIndex}`,
    date,
    time,
    level: record.level,
    module: record.module,
    event: `事件 0x${code}`,
    summary: record.summary,
    rawText: `${date} ${time} ${record.module} ${record.summary} code=0x${code}`,
  };
}

function storedDate(dateYyyymmdd: number) {
  if (dateYyyymmdd === 0) return "--";
  const raw = String(dateYyyymmdd).padStart(8, "0");
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function storedTime(dateYyyymmdd: number, timestampSec: number) {
  if (dateYyyymmdd === 0 || timestampSec === 0) return "--";
  const date = new Date(timestampSec * 1000);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function u16Le(value: number) {
  return Uint8Array.of(value & 0xff, (value >>> 8) & 0xff);
}

function u32Le(value: number) {
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  );
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function hex16(value: number) {
  return value.toString(16).toUpperCase().padStart(4, "0");
}

function allowedDeviceName(name: string): boolean {
  return DEVICE_NAME_HINTS.some((hint) => name.includes(hint));
}

function compareBySignal(left: BleDevice, right: BleDevice): number {
  return (right.rssi ?? -1000) - (left.rssi ?? -1000);
}

function sameUuid(left: string, right: string): boolean {
  return normalizeUuid(left) === normalizeUuid(right);
}

function normalizeUuid(uuid: string): string {
  return uuid.replace(/-/g, "").toLowerCase();
}

function bluetoothErrorMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null && "errCode" in error ? Number(error.errCode) : 0;
  if (code === 10001) return "手机蓝牙不可用，请开启蓝牙后重试";
  if (code === 10000) return "蓝牙适配器未初始化";
  if (code === 10006) return "蓝牙设备已断开";
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
