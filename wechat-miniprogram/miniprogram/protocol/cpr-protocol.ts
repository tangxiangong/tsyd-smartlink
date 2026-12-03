import { INJECTION_LOG_CODES, injectionLogModule, injectionLogEvent, injectionLogSummary, type InjectionLogDetail } from "./injection-log";
import { decodeUtf8 } from "./utf8";
import {
  DeviceFrameStreamDecoder,
  DeviceProtocolError,
  MAX_DEVICE_PAYLOAD_LEN,
  createDeviceFrame,
  decodeDeviceFrame,
  encodeDeviceFrame,
  protocolVersionString,
  readU16Le,
  readU32Le,
  u32Le,
} from "./device-protocol";
import {
  AlarmLifecycle,
  type BatteryDetails,
  type UsageTimeDetails,
  type CprMode,
  type HistoricalLogRecord,
  type LogEvent,
  type LogLevel,
  type RunState,
  type StatusEvent,
  type StreamSampleEvent,
  type TargetsEvent,
} from "../services/types";
import {
  SUPPORTED_INFUSION_STORED_LOG_CODES,
  infusionStoredLogEventName,
  infusionStoredLogModuleLabel,
  infusionStoredLogSummary,
} from "./infusion-protocol";

export const CPR_PROFILE_ID = 1;
export const INFUSION_PROFILE_ID = 2;
export const INJECTION_PROFILE_ID = 3;

const HELLO_ACK_MODEL_MAX_LEN = 16;
const HELLO_ACK_SERIAL_SUFFIX_LEN = 8;

export const FrameType = {
  Hello: 0x01,
  HelloAck: 0x02,
  GetStatus: 0x03,
  Status: 0x04,
  StartStream: 0x05,
  Ack: 0x06,
  Nack: 0x07,
  StopStream: 0x08,
  AuthRequest: 0x09,
  AuthResult: 0x0a,
  WifiScanRequest: 0x0b,
  WifiScanResult: 0x0c,
  WifiProvisionBegin: 0x0d,
  WifiProvisionChunk: 0x0e,
  WifiProvisionCommit: 0x0f,
  WifiProvisionResult: 0x10,
  SetupAuthBegin: 0x11,
  SetupAuthChallenge: 0x12,
  SetupAuthProof: 0x13,
  SetupAuthResult: 0x14,
  WifiProvisionAck: 0x15,
  WifiOnboardingCancel: 0x16,
  SessionClosing: 0x17,
  StreamSample: 0x20,
  Targets: 0x21,
  GetBattery: 0x22,
  Battery: 0x23,
  GetUsageTime: 0x24,
  UsageTime: 0x25,
  LogEvent: 0x30,
  LogAck: 0x31,
  LogDayRequest: 0x32,
  LogDay: 0x33,
  StoredLogRequest: 0x34,
  StoredLog: 0x35,
  LogStorageRequest: 0x36,
  LogStorage: 0x37,
  LogModuleUsageRequest: 0x38,
  LogModuleUsage: 0x39,
  StoredLogDetailRequest: 0x3a,
  StoredLogDetail: 0x3b,
  /** Opens or resumes a wireless export snapshot. */
  HistoryExportOpen: 0x40,
  /** Returns the accepted snapshot token and batch limit. */
  HistoryExportOpened: 0x41,
  /** Reads a descending range from a snapshot. */
  HistoryExportRead: 0x42,
  /** Carries one sequenced fragment of the current batch. */
  HistoryExportData: 0x43,
  /** Terminates the current batch with a status and checksum. */
  HistoryExportEnd: 0x44,
  /** Grants more data fragments to the current batch. */
  HistoryExportCredit: 0x45,
  /** Closes the current stream while preserving the snapshot. */
  HistoryExportClose: 0x46,
  /** Reads a directory entry from the frozen snapshot. */
  HistoryExportDay: 0x47,
  Error: 0x7f,
} as const;

export type FrameType = (typeof FrameType)[keyof typeof FrameType];

export type SessionCloseReason =
  | "shutdown"
  | "bluetoothDisabled"
  | "wifiDisabled"
  | "radioRestart";

export function decodeSessionClosing(payload: ArrayLike<number>): {
  reason: SessionCloseReason;
  message: string;
} {
  const bytes = exactBytes(payload, 1);
  switch (bytes[0]) {
    case 0x01: return { reason: "shutdown", message: "设备已关机" };
    case 0x02: return { reason: "bluetoothDisabled", message: "设备蓝牙已关闭" };
    case 0x03: return { reason: "wifiDisabled", message: "设备 Wi-Fi 已关闭" };
    case 0x04: return { reason: "radioRestart", message: "设备无线模块正在重启" };
    default: return invalid();
  }
}

export interface CprFrame {
  profileId: number;
  frameType: FrameType;
  seq: number;
  payload: Uint8Array;
}

export interface HelloAckPayload {
  profileId: number;
  protocolVersion: string;
  firmware: string;
  productNumber: string | null;
  model: string;
}

export interface LogDayPayload {
  totalDays: number;
  valid: boolean;
  dateYyyymmdd: number;
  recordCount: number;
}

/** 规范日志模块目录的条目数，与固件 `LOG_LFS_MODULE_COUNT` 一致。 */
export const LOG_MODULE_COUNT = 7;

export interface LogStoragePayload {
  online: boolean;
  mounted: boolean;
  hadWriteError: boolean;
  capacityBytes: number;
  totalRecords: number;
  recordSlotSize: number;
  totalDays: number;
}

export interface SetupAuthChallengePayload {
  sessionId: number;
  nonce: Uint8Array;
  staMac: Uint8Array;
}

export interface WifiProvisionEndpoint {
  host: string;
  port: number;
}

export class CprProtocolError extends Error {
  readonly code:
    | "payload-too-long"
    | "bad-profile"
    | "unknown-frame-type"
    | "invalid-payload"
    | "device-frame";

  constructor(
    code:
      | "payload-too-long"
      | "bad-profile"
      | "unknown-frame-type"
      | "invalid-payload"
      | "device-frame",
  ) {
    super(code);
    this.code = code;
    this.name = "CprProtocolError";
  }
}

const frameTypes = new Set<number>(Object.values(FrameType));
const supportedFaultCodes = new Set([0x0000, 0x0110, 0x0306, 0x0405, 0x0605, 0x0101, 0x0601, 0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503]);
export const SUPPORTED_CPR_LOG_CODES = [
    0x0101, 0x0102, 0x0103, 0x0104, 0x0105, 0x0106, 0x0107, 0x0108, 0x0109, 0x010a, 0x010b, 0x010c, 0x010d, 0x010e, 0x010f, 0x0110,
    0x0201, 0x0202, 0x0203, 0x0204,
    0x0301, 0x0302, 0x0303, 0x0304, 0x0305, 0x0306,
    0x0401, 0x0402, 0x0403, 0x0404, 0x0405,
    0x0501, 0x0502, 0x0503,
    0x0601, 0x0602, 0x0603, 0x0604, 0x0605, 0x0606, 0x0607, 0x0608, 0x0609, 0x060a, 0x060b,
    0x0701, 0x0702, 0x0703, 0x0704, 0x0705, 0x0706, 0x0707, 0x0708, 0x0709, 0x070a,
] as const;
export function createCprFrame(
  frameType: FrameType,
  seq: number,
  payload: ArrayLike<number> = [],
  profileId = CPR_PROFILE_ID,
): CprFrame {
  if (payload.length > MAX_DEVICE_PAYLOAD_LEN) throw new CprProtocolError("payload-too-long");
  if (profileId !== CPR_PROFILE_ID && profileId !== INFUSION_PROFILE_ID && profileId !== INJECTION_PROFILE_ID) {
    throw new CprProtocolError("bad-profile");
  }
  return {
    profileId,
    frameType,
    seq: seq & 0xff,
    payload: Uint8Array.from(Array.from(payload)),
  };
}

export function encodeCprFrame(frame: CprFrame): Uint8Array {
  return encodeDeviceFrame(
    createDeviceFrame(frame.profileId, frame.frameType, frame.seq, frame.payload),
  );
}

export function decodeCprFrame(input: ArrayLike<number>): CprFrame {
  try {
    const frame = decodeDeviceFrame(input);
    if (frame.profileId !== CPR_PROFILE_ID && frame.profileId !== INFUSION_PROFILE_ID && frame.profileId !== INJECTION_PROFILE_ID) throw new CprProtocolError("bad-profile");
    if (!frameTypes.has(frame.opcode)) throw new CprProtocolError("unknown-frame-type");
    return createCprFrame(frame.opcode as FrameType, frame.seq, frame.payload, frame.profileId);
  } catch (error) {
    if (error instanceof CprProtocolError) throw error;
    if (error instanceof DeviceProtocolError) throw new CprProtocolError("device-frame");
    throw error;
  }
}

export class CprFrameStreamDecoder {
  private readonly generic = new DeviceFrameStreamDecoder();

  constructor(private readonly expectedProfileId?: number) {}

  push(chunk: ArrayBuffer | ArrayLike<number>): Array<CprFrame | Error> {
    return this.generic.push(chunk).map((result) => {
      if (result instanceof Error) return result;
      if ((this.expectedProfileId !== undefined && result.profileId !== this.expectedProfileId)
        || (result.profileId !== CPR_PROFILE_ID && result.profileId !== INFUSION_PROFILE_ID && result.profileId !== INJECTION_PROFILE_ID)) {
        return new CprProtocolError("bad-profile");
      }
      if (!frameTypes.has(result.opcode)) return new CprProtocolError("unknown-frame-type");
      return createCprFrame(result.opcode as FrameType, result.seq, result.payload, result.profileId);
    });
  }
}

export function decodeHelloAckPayload(payload: ArrayLike<number>, profileId = CPR_PROFILE_ID): HelloAckPayload {
  const bytes = toBytes(payload);
  if (bytes.length < 5) invalid();
  const modelLength = bytes[3];
  const suffixLength = bytes[4];
  if (modelLength < 1 || modelLength > HELLO_ACK_MODEL_MAX_LEN
      || (suffixLength !== 0 && suffixLength !== HELLO_ACK_SERIAL_SUFFIX_LEN)
      || bytes.length !== 5 + modelLength + suffixLength) invalid();
  const model = String.fromCharCode(...bytes.slice(5, 5 + modelLength));
  const suffix = String.fromCharCode(...bytes.slice(5 + modelLength));
  if (!/^[A-Za-z0-9-]+$/.test(model) || (suffixLength > 0 && !/^\d{8}$/.test(suffix))) invalid();
  return {
    profileId,
    protocolVersion: protocolVersionString(),
    firmware: `${bytes[0]}.${bytes[1]}.${bytes[2]}`,
    model,
    productNumber: suffixLength === 0 ? null : `${model}${suffix}`,
  };
}

export function decodeSetupAuthChallenge(
  payload: ArrayLike<number>,
): SetupAuthChallengePayload {
  const bytes = exactBytes(payload, 26);
  const sessionId = readU32Le(bytes, 0);
  if (sessionId === 0) invalid();
  return {
    sessionId,
    nonce: bytes.slice(4, 20),
    staMac: bytes.slice(20, 26),
  };
}

export function createWifiProvisionAck(
  seq: number,
  sessionId: number,
  profileId = CPR_PROFILE_ID,
): CprFrame {
  return createCprFrame(FrameType.WifiProvisionAck, seq, u32Le(sessionId), profileId);
}

export function createWifiOnboardingCancel(
  seq: number,
  sessionId: number,
  reason = 1,
  profileId = CPR_PROFILE_ID,
): CprFrame {
  const payload = new Uint8Array(5);
  payload.set(u32Le(sessionId), 0);
  payload[4] = reason & 0xff;
  return createCprFrame(FrameType.WifiOnboardingCancel, seq, payload, profileId);
}

export function decodeWifiProvisionResult(
  payload: ArrayLike<number>,
): WifiProvisionEndpoint {
  const bytes = exactBytes(payload, 9);
  if (bytes[0] > 1) invalid();
  if (bytes[0] !== 0) {
    const errorCode = readU16Le(bytes, 1);
    if ([45, 66, 68, 0x0106].includes(errorCode)) {
      throw new Error("设备拒绝 Wi-Fi 名称或密码，请检查后重试");
    }
    if ([69, 70].includes(errorCode)) {
      throw new Error("设备未找到目标 Wi-Fi，请确认网络为 2.4 GHz 且信号良好");
    }
    throw new Error("设备接入目标 Wi-Fi 失败，请稍后重试");
  }
  const octets = Array.from(bytes.slice(3, 7));
  if (!validDeviceIpv4(octets)) invalid();
  const port = readU16Le(bytes, 7);
  if (port === 0) invalid();
  return { host: octets.join("."), port };
}

export function decodeStatusPayload(payload: ArrayLike<number>, sessionId: string): StatusEvent {
  const bytes = exactBytes(payload, 10);
  const faultCode = readU16Le(bytes, 7);
  if (!supportedFaultCodes.has(faultCode)) invalid();
  const battery = bytes[6];
  if (battery !== 0xff && battery > 100) invalid();
  const chargeState = (["notCharging", "charging", "complete"] as const)[bytes[9]];
  if (chargeState === undefined) invalid();
  const state = decodeRunState(bytes[0]);
  if ((state === "fault") !== (faultCode !== 0)) invalid();
  const mode = decodeCprMode(bytes[1]);
  if (state !== "running" && mode !== "unknown") invalid();

  return {
    sessionId,
    state,
    mode,
    runtimeSeconds: readU32Le(bytes, 2),
    batteryPercent: battery === 0xff ? null : battery,
    faultCode,
    chargeState,
  };
}

export interface UsageTimePage {
  page: number;
  status: number;
  known: boolean;
  token: number;
  firstDay: number;
  total: number;
  days: number[];
}

export function decodeUsageTimePage(payload: ArrayLike<number>, expectedPage: number): UsageTimePage {
  const bytes = exactBytes(payload, 28);
  if ((expectedPage !== 0 && expectedPage !== 1 && expectedPage !== 2) || bytes[0] !== expectedPage
    || bytes[1] > 2 || bytes[2] > 1 || (bytes[1] === 1 && bytes[2] === 0)) invalid();
  const total = readU32Le(bytes, 8) + readU32Le(bytes, 12) * 0x100000000;
  const firstDay = readU32Le(bytes, 4);
  const days = Array.from({ length: 3 }, (_, i) => readU32Le(bytes, 16 + i * 4));
  if (!Number.isSafeInteger(total) || firstDay > 99_999_994
    || (expectedPage === 2 && (days[1] !== 0 || days[2] !== 0))
    || (bytes[2] === 0 && (total !== 0 || days.some(day => day !== 0)))) invalid();
  return { page: bytes[0], status: bytes[1], known: bytes[2] === 1, token: bytes[3], firstDay, total, days };
}

export function combineUsageTimePages(first: UsageTimePage, second: UsageTimePage, third: UsageTimePage): UsageTimeDetails {
  if (first.page !== 0 || second.page !== 1 || third.page !== 2
    || [second, third].some(page => first.token !== page.token
      || first.firstDay !== page.firstDay || first.total !== page.total
      || first.status !== page.status || first.known !== page.known)) invalid();
  const days = [...first.days, ...second.days, third.days[0]];
  if (days.reduce((sum, day) => sum + day, 0) > first.total) invalid();
  return {
    firstDay: first.firstDay,
    status: (["loading", "ready", "storageError"] as const)[first.status],
    totalSeconds: first.known ? first.total : null,
    daySeconds: days.map(day => first.known ? day : null),
  };
}

export function decodeBatteryPayload(payload: ArrayLike<number>): BatteryDetails {
  const bytes = exactBytes(payload, 7);
  const stateOfHealth = bytes[0];
  if (stateOfHealth !== 0xff && stateOfHealth > 100) invalid();
  const optionalU16 = (offset: number) => {
    const value = readU16Le(bytes, offset);
    return value === 0xffff ? null : value;
  };

  return {
    stateOfHealthPercent: stateOfHealth === 0xff ? null : stateOfHealth,
    cycleCount: optionalU16(1),
    remainingCapacityMah: optionalU16(3),
    fullChargeCapacityMah: optionalU16(5),
  };
}

export function decodeStreamSamplePayload(
  payload: ArrayLike<number>,
  sessionId: string,
): StreamSampleEvent {
  const bytes = exactBytes(payload, 14);
  const flags = bytes[13];
  return {
    sessionId,
    depthMm: fixedX10IfValid(readU16Le(bytes, 0), flags, 0),
    rateBpm: fixedX10IfValid(readU16Le(bytes, 2), flags, 1),
    tidalVolumeMl: valueIfValid(readU16Le(bytes, 4), flags, 2),
    etco2Mmhg: fixedX10IfValid(readU16Le(bytes, 6), flags, 3),
    respirationRateBpm: valueIfValid(readU16Le(bytes, 8), flags, 6),
    spo2Percent: flagIsSet(flags, 4) ? bytes[10] : null,
    pulseRateBpm: valueIfValid(readU16Le(bytes, 11), flags, 5),
    flags,
  };
}

export function decodeTargetsPayload(payload: ArrayLike<number>, sessionId: string): TargetsEvent {
  const bytes = exactBytes(payload, 6);
  return {
    sessionId,
    targetDepthMm: optionalFixedX10(readU16Le(bytes, 0)),
    targetRateBpm: optionalFixedX10(readU16Le(bytes, 2)),
    targetTidalVolumeMl: optionalValue(readU16Le(bytes, 4)),
  };
}

export function decodeLogEventPayload(payload: ArrayLike<number>, sessionId: string): LogEvent {
  const bytes = exactBytes(payload, 8);
  const level = decodeLogLevel(bytes[0]);
  if (level !== "WARN" && level !== "ERROR") invalid();
  const module = bytes[1];
  const code = readU16Le(bytes, 2);
  validateLogCatalogEntry(module, code, CPR_PROFILE_ID);
  const arg0 = readU16Le(bytes, 4);
  const arg1 = readU16Le(bytes, 6);
  if (code >= 0x010c && code <= 0x010e && (!opticalAlarmLiveValid(arg0, arg1) || (arg0 & 0xff) !== code - 0x010b)) invalid();
  if (code === 0x060b && !opticalAlarmLiveValid(arg0, arg1) && !(arg0 >= 4 && arg0 <= 12 && arg1 === 0)) invalid();
  return {
    sessionId,
    level,
    module: logModuleLabel(module),
    eventName: logEventLabel(code, arg0, arg1),
    code,
    arg0,
    arg1,
    summary: logEventSummary(code, arg0, arg1),
    alarmLifecycle: AlarmLifecycle.Transient,
  };
}

export function decodeLogDayPayload(payload: ArrayLike<number>): LogDayPayload {
  const bytes = exactBytes(payload, 11);
  if (bytes[2] !== 0 && bytes[2] !== 1) invalid();
  return {
    totalDays: readU16Le(bytes, 0),
    valid: bytes[2] === 1,
    dateYyyymmdd: readU32Le(bytes, 3),
    recordCount: readU32Le(bytes, 7),
  };
}

const LOG_STORAGE_FLAG_ONLINE = 1 << 0;
const LOG_STORAGE_FLAG_MOUNTED = 1 << 1;
const LOG_STORAGE_FLAG_WRITE_ERROR = 1 << 2;

export function decodeLogStoragePayload(payload: ArrayLike<number>): LogStoragePayload {
  const bytes = exactBytes(payload, 13);
  const flags = bytes[0];
  return {
    online: (flags & LOG_STORAGE_FLAG_ONLINE) !== 0,
    mounted: (flags & LOG_STORAGE_FLAG_MOUNTED) !== 0,
    hadWriteError: (flags & LOG_STORAGE_FLAG_WRITE_ERROR) !== 0,
    capacityBytes: readU32Le(bytes, 1),
    totalRecords: readU32Le(bytes, 5),
    recordSlotSize: readU16Le(bytes, 9),
    totalDays: readU16Le(bytes, 11),
  };
}

/** 按日志模块分类的记录条数，下标 `i` 对应 `moduleId = i + 1`。 */
export function decodeLogModuleUsagePayload(
  payload: ArrayLike<number>,
  profileId = CPR_PROFILE_ID,
): number[] {
  const moduleCount = profileId === INFUSION_PROFILE_ID ? 2 : LOG_MODULE_COUNT;
  const bytes = exactBytes(payload, moduleCount * 4);
  const records: number[] = [];
  for (let index = 0; index < moduleCount; index += 1) {
    records.push(readU32Le(bytes, index * 4));
  }
  return records;
}

/** Profile 3 STORED_LOG: 16-byte event header, then rate, VTBD, total and dose. */
const INJECTION_STORED_LOG_PAYLOAD_LEN = 32;
/** Profile 3 STORED_LOG_DETAIL: size, pressure, dose unit, stages, brand text. */
export const INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN = 32;

/**
 * Returns the fixed width of the stored-log response for a device profile.
 * @param profileId Negotiated SmartLink profile identifier.
 * @returns The stored-log payload size in bytes.
 * @throws CprProtocolError if the profile does not define a stored-log format.
 */
export function storedLogPayloadLength(profileId: number): number {
  switch (profileId) {
    case CPR_PROFILE_ID: return 31;
    case INFUSION_PROFILE_ID: return 12;
    case INJECTION_PROFILE_ID: return INJECTION_STORED_LOG_PAYLOAD_LEN;
    default: throw new CprProtocolError("bad-profile");
  }
}

/** Combines the value tail of a Profile 3 STORED_LOG with its STORED_LOG_DETAIL. */
export function decodeInjectionLogDetail(storedLog: ArrayLike<number>, detail: ArrayLike<number>): InjectionLogDetail {
  const stored = exactBytes(storedLog, INJECTION_STORED_LOG_PAYLOAD_LEN);
  const bytes = exactBytes(detail, INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN);
  if (bytes[5] > INJECTION_STORED_LOG_DETAIL_PAYLOAD_LEN - 6) invalid();
  const brand = decodeUtf8(bytes.slice(6, 6 + bytes[5]));
  if (brand.includes("\uFFFD")) invalid();
  return {
    rate: readU32Le(stored, 16), vtbd: readU32Le(stored, 20), total: readU32Le(stored, 24), dose: readU32Le(stored, 28),
    syringeSize: bytes[0], pressureLevel: bytes[1], doseUnit: bytes[2], stage: bytes[3], stageCount: bytes[4], brand,
  };
}

/** Profile 3 requires `detail`, the matching STORED_LOG_DETAIL payload. */
export function decodeStoredLogPayload(
  payload: ArrayLike<number>,
  dateYyyymmdd: number,
  recordIndex: number,
  profileId = CPR_PROFILE_ID,
  detail?: ArrayLike<number>,
): HistoricalLogRecord {
  const bytes = exactBytes(payload, storedLogPayloadLength(profileId));
  const module = bytes[5];
  const code = readU16Le(bytes, 6);
  validateLogCatalogEntry(module, code, profileId);
  const arg0 = readU16Le(bytes, profileId === CPR_PROFILE_ID ? 11 : 8);
  const arg1 = readU16Le(bytes, profileId === CPR_PROFILE_ID ? 13 : 10);
  if (profileId === CPR_PROFILE_ID && (bytes[10] > 20 || code === 0x0104)) invalid();
  if (profileId === CPR_PROFILE_ID &&
      !mccHistoryDetailsValid(code, readU16Le(bytes, 8), bytes.slice(11, 11 + bytes[10]))) invalid();
  const infusionProfile = profileId === INFUSION_PROFILE_ID;
  const injectionProfile = profileId === INJECTION_PROFILE_ID;
  const timestampSec = readU32Le(bytes, 0);
  if (injectionProfile && (arg0 > 2 || arg1 > 7 || (timestampSec >= 86400 && timestampSec !== 0xffffffff))) invalid();
  if (injectionProfile && detail === undefined) invalid();
  const injection = injectionProfile && detail !== undefined ? decodeInjectionLogDetail(bytes, detail) : undefined;
  return {
    profileId,
    dateYyyymmdd: injectionProfile ? readU32Le(bytes, 12) : dateYyyymmdd,
    recordIndex,
    timestampSec: readU32Le(bytes, 0),
    level: decodeLogLevel(bytes[4]),
    module: injectionProfile ? injectionLogModule(module) : infusionProfile ? infusionStoredLogModuleLabel(module) : logModuleLabel(module),
    eventName: injectionProfile ? injectionLogEvent(code) : infusionProfile ? infusionStoredLogEventName(code) : (code === 0x0105 && (readU16Le(bytes, 8) & 0x8000)) ? "按压启动" : logEventLabel(code, arg0, arg1),
    code,
    arg0,
    arg1,
    summary: injectionProfile ? injectionLogSummary(code, arg0, arg1, injection) : infusionProfile ? infusionStoredLogSummary(code, arg0, arg1) : mccHistorySummary(code, readU16Le(bytes, 8), bytes.slice(11, 11 + bytes[10])),
    ...(injection ? { injection } : {}),
  };
}


function activeAlarmName(id: number): string {
  return ["设备报警", "位置传感器异常", "位置传感器 A 异常", "位置传感器 B 异常", "电机故障", "低电量警告", "无线连接失败", "电池耗尽", "呼末 CO₂ 模组未连接", "按压异常", "通气异常", "电池通信异常", "系统错误：主从 SPI 通信异常"][id] ?? "设备报警";
}

// 20-byte optical alarm trigger snapshot. Keep the two client codecs independent.
function opticalAlarmU16(p: Uint8Array, offset: number): number {
  return p[offset] | (p[offset + 1] << 8);
}
function opticalAlarmChannelReason(status: number, depth: number): number {
  return status === 4 ? 3 : status === 1 && depth > 72 ? 4 : status !== 1 && status !== 2 ? 5 : 0;
}
function opticalAlarmLiveValid(arg0: number, detail: number): boolean {
  const id = arg0 & 0xff, reason = arg0 >>> 8, mask = detail & 3, measured = detail >>> 2;
  if (id < 1 || id > 3 || reason > 7) return false;
  switch (reason) {
    case 0: return detail === 0;
    case 1: return mask === (id === 1 ? 3 : id === 2 ? 1 : 2);
    case 2: return id === 1 && (detail & 0xff) <= 72 && (detail >>> 8) <= 72 && Math.abs((detail & 0xff) - (detail >>> 8)) > 2;
    case 3: case 4: case 5: return id === 1 && mask !== 0 && measured >= 5 && measured <= 255;
    case 6: return id === 1 && mask !== 0 && measured >= 10 && measured <= 255;
    case 7: return id === 1 && mask === 3 && measured >= 5 && measured <= 255;
    default: return false;
  }
}
function opticalAlarmSnapshotValid(p: Uint8Array): boolean {
  if (p.length !== 20 || p[4] > 3 || p[5] > 3 || p[17] > 3 || (p[4] & ~p[5]) !== 0 || !opticalAlarmLiveValid(opticalAlarmU16(p, 0), opticalAlarmU16(p, 2))) return false;
  const mask = p[17], detail = opticalAlarmU16(p, 2), limit = opticalAlarmU16(p, 18);
  if (p[1] === 0) return mask === 0 && limit === 0;
  if (p[1] === 1) return limit === 20 && (detail & 3) === mask && (p[4] & mask) === 0;
  if (p[1] === 2) return mask === 3 && p[4] === 3 && p[8] === 1 && p[9] === 1 && p[6] <= 72 && p[7] <= 72 && Math.abs(p[6] - p[7]) > 2 && limit === 2 && detail === (p[6] | (p[7] << 8));
  if ((detail & 3) !== mask || (p[4] & mask) !== mask) return false;
  if (p[1] === 6) return limit === 10 && p[16] >= 10 && (detail >>> 2) === p[16] && mask === p[4] && [0, 1].every(ch => !(p[4] & (1 << ch)) || p[8 + ch] === 2);
  if (limit !== 5) return false;
  let measured = 0, reason = 0;
  for (let ch = 0; ch < 2; ch++) {
    if (!(mask & (1 << ch))) continue;
    const candidate = opticalAlarmChannelReason(p[8 + ch], p[6 + ch]);
    if (!candidate || p[14 + ch] < 5) return false;
    measured = Math.max(measured, p[14 + ch]);
    reason = !reason || reason === candidate ? candidate : 7;
  }
  return p[1] === reason && (detail >>> 2) === measured;
}
function opticalAlarmLiveSummary(arg0: number, detail: number, english = false): string {
  if (!opticalAlarmLiveValid(arg0, detail)) return english ? "Optical alarm cause data is invalid" : "光耦报警原因数据无效";
  const reason = arg0 >>> 8, mask = detail & 3, measured = detail >>> 2;
  const channel = english ? (mask === 1 ? "Channel A" : mask === 2 ? "Channel B" : "Channels A/B") : (mask === 1 ? "A路" : mask === 2 ? "B路" : "A/B路");
  const prefix = english ? ((arg0 & 0xff) === 1 ? "Optical fault" : "Optical warning") : ((arg0 & 0xff) === 1 ? "光耦故障" : "光耦警告");
  if (reason === 0) return english ? `${prefix}: triggered; diagnostic snapshot was not retained` : `${prefix}：报警已触发，触发诊断未保留`;
  if (reason === 1) {
    if (!measured) return english ? `${prefix}: ${channel} offline; receive timeout threshold 20 ms` : `${prefix}：${channel}通信离线，接收超时门限20 ms`;
    return english ? `${prefix}: ${channel} offline; no validated data frame for ${measured === 16383 ? "at least " : ""}${measured} ms (threshold 20 ms)` : `${prefix}：${channel}通信离线，${measured === 16383 ? "至少" : "已"}${measured} ms未收到通过校验的数据帧（门限20 ms）`;
  }
  if (reason === 2) {
    const a = detail & 0xff, b = detail >>> 8, diff = Math.abs(a - b);
    return english ? `${prefix}: A=${a} mm, B=${b} mm, difference ${diff} mm exceeds 2 mm` : `${prefix}：A=${a} mm，B=${b} mm，偏差${diff} mm，超过2 mm`;
  }
  const zh: Record<number, string> = {3: "位型错误", 4: "有效状态深度超出0～72 mm", 5: "未知或组合采样状态", 6: "无有效遮挡", 7: "多种采样异常"};
  const en: Record<number, string> = {3: "invalid obstruction pattern", 4: "valid-status depth outside 0–72 mm", 5: "unknown or combined sample status", 6: "no valid obstruction", 7: "multiple sample anomalies"};
  const limit = reason === 6 ? 10 : 5;
  return english ? `${prefix}: ${channel}, ${en[reason]}, ${measured} consecutive checks (threshold ${limit})` : `${prefix}：${channel}${zh[reason]}，连续${measured}次检查（门限${limit}次）`;
}
function opticalAlarmSnapshotSummary(p: Uint8Array): string {
  if (!opticalAlarmSnapshotValid(p)) return "光耦报警原因数据无效";
  let text = opticalAlarmLiveSummary(opticalAlarmU16(p, 0), opticalAlarmU16(p, 2));
  for (let ch = 0; ch < 2; ch++) {
    const name = ch === 0 ? "A" : "B";
    if (!(p[5] & (1 << ch))) { text += `；${name}[未收到数据]`; continue; }
    const online = !!(p[4] & (1 << ch)), valid = p[8 + ch] === 1 && p[6 + ch] <= 72;
    const status = p[8 + ch] === 1 ? (valid ? "有效" : "深度超量程") : p[8 + ch] === 2 ? "无有效遮挡" : p[8 + ch] === 4 ? "位型错误" : `未知或组合状态0x${p[8 + ch].toString(16).padStart(2, "0").toUpperCase()}`;
    const depth = online && valid ? `深度${p[6 + ch]} mm` : `深度不可用（缓存${p[6 + ch]} mm）`;
    const age = opticalAlarmU16(p, 10 + 2 * ch);
    text += `；${name}[${online ? "在线" : "离线"}，${status}，${depth}，帧龄${age === 65535 ? "至少" : ""}${age} ms，异常${p[14 + ch]}次检查]`;
  }
  return text;
}

function mccHistoryDetailsValid(code: number, flags: number, p: Uint8Array): boolean {
  if (flags & 0x8000) return p.length === 12 && [0x0101,0x0105,0x0106,0x0107].includes(code);
  switch (code) {
    case 0x060b: return flags === 0 && (opticalAlarmSnapshotValid(p) || (p.length === 1 && p[0] >= 4 && p[0] <= 12));
    case 0x0708: return p.length === 2 && p[0] <= 1;
    case 0x0709: case 0x070a: return p.length === 0;
    case 0x0403: return p.length === 4 && p[0] <= 1 && p[1] <= 1;
    case 0x0109: return !(flags & 8) || (p.length === 18 && p[0] === 1 && p[1] <= 3 && p[2] <= 4
      && p[3] <= 6 && p[4] <= 10 && p[5] <= 3 && p[8] <= 3 && p[9] <= 3 && ((p[3] <= 1) === (p[4] === 0)));
    case 0x0104: case 0x0105: return false;
    case 0x0103: case 0x0301: return p.length === 8;
    case 0x0204: return p.length === 8 && p[6] >= 1 && p[6] <= 2 && p[7] >= 3 && p[7] <= 5;
    case 0x0203: case 0x0501: return p.length === 10;
    case 0x0303: return p.length === 8 && p[6] <= 2;
    case 0x0606: return p.length === 8 && p[0] === 2 && p[1] >= 1 && p[1] <= 8;
    case 0x060a: return p.length === 4 || (p.length === 20 && p[0] === 6 && p[1] === 10);
    case 0x0703: return p.length === 6;
    case 0x0704: case 0x0705: case 0x0609: return p.length === 1;
    default: return true;
  }
}

export function mccHistorySummary(code: number, flags: number, p: Uint8Array): string {
  const mode = (v: number) => ["15:2","30:2","50:2","CCV","连续按压","未知模式","儿童"][v] ?? "未知模式";
  const fault = (v: number) => ["按压故障停机","传感器故障","传感器失联","下压深度异常","下压无进展","回弹超时","归位命令超时","归位传感器故障","归位运动超时","停止超时","启动命令超时","连续无效按压","电机失联","启动位置不满足","电机反向异常","运动安全越界","按压频率持续超差","重复超深"][v] ?? "按压故障停机";
  if ((flags & 0x8000) && p.length === 12) {
    const seconds = readU32Le(p, 6);
    const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(v => String(v).padStart(2,"0")).join(":");
    if (code === 0x0101) return fault(readU16Le(p,10)) + " " + duration;
    if (code === 0x0106) return "通气中止 " + duration;
    if (code !== 0x0105 && code !== 0x0107) invalid();
    return (code === 0x0105 ? "按压启动" : "按压停止") + " " + mode(p[0]) + " " +
      readU16Le(p,2) + " " + (p[1]/10).toFixed(1) + " " + readU16Le(p,4) +
      (code === 0x0107 ? " " + duration : "");
  }
  if (code === 0x0606 && p.length === 8 && p[0] === 2) {
    const before = readU16Le(p,2), after = readU16Le(p,4);
    if (p[1] === 1) return "模式修改 " + mode(before) + "->" + mode(after);
    if (p[1] === 3) return "深度修改 " + (before/10).toFixed(1) + "->" + (after/10).toFixed(1);
    if (p[1] === 7) return "恢复出厂设置完成";
    if (p[1] === 8) return "时间修改";
    const name: Record<number,string> = {2:"频率修改",4:"潮气量修改",5:"音量修改",6:"亮度修改"};
    return name[p[1]] ? name[p[1]] + " " + before + "->" + after : "记录损坏";
  }
  if (code === 0x060a && p.length >= 4 && p[0] === 6 && p[1] === 10) {
    const reason = ["未记录具体原因", "缺少有效标定", "驱动器故障", "位置未到位", "运动无进展", "运动超时"][readU16Le(p, 2)] ?? "未记录具体原因";
    return `气道阀故障：${reason}` + (p.length === 20 ? `，位置反馈 ADC ${readU16Le(p, 18)}` : "");
  }
  if (code === 0x0204 && p.length === 8 && p[7] >= 3 && p[7] <= 5) {
    const reason = ["位置未到位", "运动无进展", "运动超时"][p[7] - 3];
    return `${reason}，本次已走 ${readU16Le(p, 4)} 步，耗时 ${readU32Le(p, 0)} ms，第 ${p[6]} 次重试`;
  }
  if (code === 0x0502 && p.length === 4) return logEventSummary(code, readU16Le(p, 0), readU16Le(p, 2));
  if (code === 0x0605 && p.length === 8 && p[0] === 5) {
    const reasons = ["等待 SPI 总线锁超时", "SPI 收发失败", "指令已发出，等待从控板应答超时", "开机时主从通信自检失败",
      "持续未收到有效 SPI 帧，从控板离线", "主从链路同步失败"];
    return reasons[readU16Le(p, 4) - 0x0101] ?? "主从通信异常，记录未提供可识别的原因";
  }
  if (code === 0x060a && p.length >= 4) return (["外设","RTC","日志Flash","操作屏","按压电机","通气风扇","气道阀","光耦A","光耦B","LED板A","LED板B","电量计","从控板","CO2","Wi-Fi","蓝牙","PO50B","蜂鸣器","手柄","开关键","ADC监测"][p[0]] ?? "外设") + (["状态未知","初始化完成","已连接","连接中断","已开启","已关闭","已连接","已断开","已启动","已停止","故障","恢复连接"][p[1]] ?? "状态未知");
  if (code === 0x0501 && p.length === 10) return (["无线","Wi-Fi","蓝牙","PO50B"][p[0]] ?? "无线") + (p[3] ? "已连接" : p[2] ? "已断开" : "已关闭");
  if (code === 0x0203 && p.length === 10) return `${flags & 4 ? "通气中止" : "通气完成"}，设定潮气量 ${readU16Le(p, 0)} mL，估算输出 ${readU16Le(p, 2)} mL，耗时 ${readU16Le(p, 8)} ms`;
  if (code === 0x0103 && p.length === 8) return "按压参数 " + (p[3] | (p[5] << 8)) + " " + (p[1]/10).toFixed(1);
  if (code === 0x0109 && (flags & 8)) {
    if (!mccHistoryDetailsValid(code, flags, p)) return "归位诊断数据无效";
    const mode = ["开机归位", "启动归位", "停止归位", "停稳确认"][p[1]];
    const reason = ["完成", "等待采样超时", "采样过期或缺失", "采样状态无效", "双通道偏差超限", "串口接收恢复中",
      "位置校验失败", "归位超时或越界", "速度指令超时", "电机通信故障", "已取消"][p[4]];
    return `${mode}：${reason}，耗时 ${readU16Le(p, 6)} ms`;
  }
  if (code === 0x010a && p.length === 8 && p[0] === 3) {
    const value = readU16Le(p, 2), length = readU16Le(p, 4), timeout = readU16Le(p, 6);
    if (p[1] === 0 && timeout) return `发出指令后 ${timeout} ms 内未收到电机应答`;
    if (p[1] === 0 && length) return `电机回包无法解析，收到 ${length} 字节`;
    if (p[1] === 1) return `已发送转速指令 ${value} rpm`;
    if (p[1] === 2) return `收到电机状态回包，状态字 0x${value.toString(16).toUpperCase().padStart(2, "0")}`;
    return "记录未提供可识别的通信明细";
  }
  if (code === 0x0102 && p.length === 8) return `目标深度 ${p[1]} mm，反馈深度 ${p[2]} mm`;
  if (code === 0x0101 && p.length === 8) return (p[0] === 255 ? "启动被拒绝 " : "") + fault(readU16Le(p,6)) + `，目标深度 ${p[1]} mm，记录深度 ${p[2]} mm`;
  if (code === 0x0301 && p.length === 8) return `剩余电量 ${p[1]}%，电压 ${readU16Le(p, 2)} mV`;
  if (code === 0x0303 && p.length === 8) return (["停止充电","开始充电","充电完成"][p[6]] ?? "记录损坏") + (p[7] & 1 ? " " + p[1] : "");
  if (code === 0x0701 && p.length) return p[0] ? "手柄已插入" : "手柄已拔出";
  if (code === 0x0702 && p.length) return p[0] ? "手柄供电开启" : "手柄供电关闭";
  if (code === 0x0703 && p.length === 6) return "手柄参数 " + mode(p[0]) + " " + readU16Le(p,4) + " " + (p[1]/10).toFixed(1) + " " + readU16Le(p,2);
  if ((code === 0x0704 || code === 0x0705) && p.length === 1) return (code === 0x0704 ? "手柄启动" : "手柄停止") + (p[0] === 0 ? "请求已受理" : "请求被拒绝");
  if (code === 0x0609 && p.length === 1) return p[0] === 1 ? "用户关机" : "关机取消";
  if (code === 0x060b && p.length === 20) return opticalAlarmSnapshotSummary(p);
  if (code === 0x060b && p.length === 1) return activeAlarmName(p[0]);
  if (code === 0x0403 && p.length === 4) return co2StateSummary(readU16Le(p, 0), readU16Le(p, 2));
  if (code === 0x0708 && p.length === 2) return p[0] ? "手柄供电开启失败" : "手柄供电关闭失败";
  if (code === 0x0707 && p.length === 1 && p[0] === 1) return "手柄连接建立失败";
  if (code === 0x0707 && p.length === 1 && p[0] === 2) return "手柄接收溢出";
  if (code === 0x0602) return "设备开机";
  if (code === 0x0601 && p.length === 8) return `启动自检用时 ${readU16Le(p, 0)} ms`;
  if (code === 0x0109) return "按压头归位完成";
  if (code === 0x0603 && p.length === 8) return systemHardwareFaultSummary(readU16Le(p, 0), readU16Le(p, 2));
  if (code === 0x0607 && p.length === 4) return logStorageFaultSummary(readU16Le(p, 0), readU16Le(p, 2));
  return logEventLabel(code);
}

export function decodeAuthResult(payload: ArrayLike<number>): void {
  const bytes = exactBytes(payload, 1);
  if (bytes[0] === 0) return;
  if (bytes[0] === 1) throw new Error("蓝牙配对码错误");
  if (bytes[0] === 2) throw new Error("蓝牙配对失败次数过多，请 30 秒后重试");
  if (bytes[0] === 3) throw new Error("设备要求先完成蓝牙配对认证");
  throw new Error("设备返回了无效的蓝牙配对结果");
}

export function decodeWifiAuthResult(payload: ArrayLike<number>): void {
  const bytes = exactBytes(payload, 1);
  if (bytes[0] === 0) return;
  if (bytes[0] === 1) throw new Error("Wi-Fi 配对码错误");
  if (bytes[0] === 2) throw new Error("Wi-Fi 配对失败次数过多，请 30 秒后重试");
  if (bytes[0] === 3) throw new Error("设备要求先完成 Wi-Fi 配对认证");
  throw new Error("设备返回了无效的 Wi-Fi 配对结果");
}

function validateLogCatalogEntry(module: number, code: number, profileId: number): void {
  const supportedCodes = profileId === INJECTION_PROFILE_ID ? INJECTION_LOG_CODES : profileId === INFUSION_PROFILE_ID
    ? SUPPORTED_INFUSION_STORED_LOG_CODES
    : SUPPORTED_CPR_LOG_CODES;
  const maxModule = profileId === INJECTION_PROFILE_ID ? 4 : profileId === INFUSION_PROFILE_ID ? 2 : 7;
  if (
    module < 1
    || module > maxModule
    || module !== (code >> 8)
    || !supportedCodes.includes(code)
  ) invalid();
}

function decodeRunState(value: number): RunState {
  if (value === 0) return "idle";
  if (value === 1) return "running";
  if (value === 2) return "paused";
  if (value === 3) return "fault";
  return invalid();
}

function decodeCprMode(value: number): CprMode {
  const modes: CprMode[] = [
    "unknown",
    "continuousCompression",
    "continuousVentilation",
    "15:2",
    "30:2",
    "50:2",
    "ccv",
    "child",
  ];
  return modes[value] ?? invalid();
}

function decodeLogLevel(value: number): LogLevel {
  const levels: LogLevel[] = ["INFO", "WARN", "ERROR", "DEBUG"];
  return levels[value] ?? invalid();
}

export function logModuleLabel(module: number): string {
  return (
    {
      1: "按压控制",
      2: "通气控制",
      3: "电池管理",
      4: "EtCO₂ 监测",
      5: "无线通信",
      6: "系统",
      7: "有线手柄",
    }[module] ?? invalid()
  );
}

export function logEventLabel(code: number, arg0?: number, arg1 = 0): string {
  if (code === 0x060b) return arg0 === undefined ? "报警发生" : activeAlarmName(arg0 & 0xff);
  if (code === 0x0603) return systemHardwareFaultEventLabel(arg0 ?? 0, arg1);
  return (
    {
      0x0110: "按压异常",
      0x0306: "电池通信异常",
      0x0405: "通气异常",
      0x0708: "手柄供电控制失败",
      0x0709: "手柄供电控制恢复",
      0x070a: "手柄通信恢复",
      0x010c: "位置传感器异常",
      0x010d: "位置传感器 A 异常",
      0x010e: "位置传感器 B 异常",
      0x010f: "电机故障",
      0x0304: "低电量警告",
      0x0305: "电池耗尽",
      0x0404: "呼末 CO₂ 模组未连接",
      0x0503: "无线连接失败",

      0x0101: "按压硬件故障",
      0x0102: "按压参数异常",
      0x0103: "按压参数变更",
      0x0104: "按压周期记录",
      0x0105: "按压模式变更",
      0x0106: "按压通气联动",
      0x0107: "按压停止",
      0x0108: "按压传感器就绪",
      0x0109: "按压归位",
      0x010a: "电机通信",
      0x010b: "按压传感器异常",
      0x0201: "通气硬件故障",
      0x0202: "通气参数变更",
      0x0204: "气道切换重试",
      0x0203: "通气输出记录",
      0x0301: "低电量",
      0x0302: "电池热插拔",
      0x0303: "充电状态",
      0x0401: "CO₂ 硬件故障",
      0x0402: "CO₂ 采样",
      0x0403: "CO₂ 状态变更",
      0x0501: "无线链路状态",
      0x0502: "无线模组故障",
      0x0601: "初始化完成",
      0x0602: "开机",
      0x0604: "从控通信就绪",
      0x0605: "系统错误：主从 SPI 通信异常",
      0x0606: "用户操作",
      0x0607: "日志存储故障",
      0x0608: "操作界面故障",
      0x0609: "安全关机",
      0x060a: "外设状态",
      0x0701: "手柄热插拔",
      0x0702: "手柄电源变更",
      0x0703: "手柄参数设置",
      0x0704: "手柄启动",
      0x0705: "手柄停止",
      0x0706: "手柄关机",
      0x0707: "手柄通信异常",
    }[code] ?? invalid()
  );
}

function logEventSummary(code: number, arg0: number, arg1: number): string {
  const first = arg0 & 0xff;
  const second = arg0 >> 8;
  const third = arg1 & 0xff;
  const fourth = arg1 >> 8;
  switch (code) {
    case 0x0110: return "按压异常";
    case 0x0306: return "电池通信异常";
    case 0x0405: return "通气异常";
    case 0x060b: return (arg0 & 0xff) <= 3 ? opticalAlarmLiveSummary(arg0, arg1) : activeAlarmName(arg0 & 0xff);
    case 0x0708: return "手柄供电控制失败";
    case 0x0709: return "手柄供电控制恢复";
    case 0x070a: return "手柄通信恢复";
    case 0x010c: case 0x010d: case 0x010e: return opticalAlarmLiveSummary(arg0, arg1);
    case 0x010f: return "电机故障";
    case 0x0304: return "低电量警告";
    case 0x0305: return "电池耗尽";
    case 0x0404: return "呼末 CO₂ 模组未连接";
    case 0x0503: return "无线连接失败";
    case 0x0101: return pressFaultSummary(first, second, third, fourth);
    case 0x0102: return `按压参数异常：目标深度 ${second} mm，实际深度 ${third} mm`;
    case 0x0103: return `按压深度已由 ${second} mm 调整为 ${third} mm`;
    case 0x0104: return `本次按压：目标 ${first} mm，实际 ${second} mm；目标频率 ${third} bpm，实际 ${fourth} bpm`;
    case 0x0105: return "工作模式已切换";
    case 0x0106: return "按压与通气的联动状态发生变化";
    case 0x0107: return "按压已停止";
    case 0x0108: return "光耦传感器通信已恢复";
    case 0x0109: return "按压归位状态发生变化";
    case 0x010a: return arg1 > 0 ? `电机回包无法解析，收到 ${arg1} 字节` : "实时记录未包含通信明细，请查看设备历史日志";
    case 0x010b: return "光耦传感器数据异常，请检查各通道状态";
    case 0x0201: return "通气机构报告故障，请检查风扇、阀门和连接";
    case 0x0202: return `通气设置已更新，设定潮气量 ${arg0} mL`;
    case 0x0204: return "气道定位未完成，设备正在重试";
    case 0x0203: return `通气输出：设定 ${arg0} mL，估算输出 ${arg1} mL`;
    case 0x0301: return `${first}号电池剩余电量 ${second}%`;
    case 0x0302: return `${first}号电池连接状态发生变化，剩余电量 ${second}%`;
    case 0x0303: return `${first}号电池充电状态发生变化，剩余电量 ${second}%`;
    case 0x0401: return "二氧化碳传感器报告故障";
    case 0x0402: return "EtCO₂ 监测收到新数据";
    case 0x0403: return co2StateSummary(arg0, arg1);
    case 0x0501: return wirelessStateSummary(arg0, arg1);
    case 0x0502: {
      const targetMask = arg0 & 0xff;
      const failures = (arg0 >> 8) & 0xff;
      const targets = [[0x01, "Wi-Fi"], [0x02, "桌面蓝牙"], [0x04, "PO50B"]]
        .filter(([mask]) => (targetMask & Number(mask)) !== 0)
        .map(([, label]) => label);
      const targetText = targets.length > 0 ? targets.join("、") : "共享无线模组";
      return `${targetText}连续 ${failures} 次启动失败，设备已断电并停止自动重试`;
    }
    case 0x0601: return arg0 > 0 ? `系统初始化完成，用时 ${arg0} ms` : "系统初始化已完成";
    case 0x0602: return "设备已开机";
    case 0x0603: return systemHardwareFaultSummary(arg0, arg1);
    case 0x0604: return arg1 > 0 ? `主控与从控通信已建立，自检用时 ${arg1} ms` : "主控与从控通信已建立";
    case 0x0605: return "系统错误：主从 SPI 通信异常，请检查连接";
    case 0x0606: return "操作员执行了一项设备操作";
    case 0x0607: return logStorageFaultSummary(arg0, arg1);
    case 0x0608: return "操作界面执行失败，请重试或检查屏幕连接";
    case 0x0609: return arg0 === 2 ? "安全关机因日志保存失败而取消，设备继续运行" : "设备已确认安全关机，正在保存日志并关闭外设";
    case 0x060a: return peripheralStateSummary(arg0, arg1);
    case 0x0701: return first === 0 ? "手柄已拔出" : "手柄已接入";
    case 0x0702: return first === 0 ? "手柄电源已关闭" : "手柄电源已开启";
    case 0x0703: return `手柄已更新设置，频率 ${arg1} bpm`;
    case 0x0704: return "已收到手柄启动操作";
    case 0x0705: return "已收到手柄停止操作";
    case 0x0706: return "已收到手柄关机操作";
    case 0x0707: return "手柄通信异常，请检查连接";
    default: return invalid();
  }
}

function systemHardwareFaultEventLabel(arg0: number, arg1: number): string {
  const reasons: Record<number, string> = {
    0xe001: "系统异常处理故障", 0xe101: "处理器不可屏蔽中断",
    0xe102: "处理器硬故障", 0xe103: "处理器内存故障",
    0xe104: "处理器总线故障", 0xe105: "处理器用法故障",
    0xe201: "任务栈溢出", 0xe202: "系统内存不足",
    0xe203: "系统配置故障", 0xe204: "任务看门狗超时",
  };
  const devices = ["系统硬件故障", "按压电机自检故障", "光耦传感器自检故障", "LED板自检故障", "通气风扇自检故障", "从控板通信自检故障"];
  return reasons[arg0] ?? devices[arg1 & 0xff] ?? "系统硬件故障";
}

function systemHardwareFaultSummary(arg0: number, arg1: number): string {
  switch (arg0) {
    case 0xe001: return "系统进入异常处理并复位";
    case 0xe101: return "处理器发生不可屏蔽中断并复位";
    case 0xe102: return "处理器发生硬故障并复位";
    case 0xe103: return "处理器发生内存管理故障并复位";
    case 0xe104: return "处理器发生总线故障并复位";
    case 0xe105: return "处理器发生用法故障并复位";
    case 0xe201: return "FreeRTOS 任务栈溢出，系统已复位";
    case 0xe202: return "FreeRTOS 动态内存分配失败，系统已复位";
    case 0xe203: return "系统配置断言失败，系统已复位";
    case 0xe204: return watchdogTimeoutSummary(arg1);
  }
  switch (arg1 & 0xff) {
    case 1: return "按压电机自检失败，请检查电机供电和通信连接";
    case 2: return "光耦传感器自检失败，请检查传感器板供电和通信连接";
    case 3: return "LED板自检失败，请检查LED板供电和通信连接";
    case 4: return "通气风扇自检失败，请检查风扇供电和控制连接";
    case 5: return "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接";
    default: return "系统硬件故障，记录未包含具体外设归因";
  }
}

function watchdogTimeoutSummary(taskMask: number): string {
  const labels = ["按压控制", "光耦采集", "操作界面", "电池管理", "从控通信", "日志存储", "调试通信"];
  const tasks = labels.filter((_, index) => (taskMask & (1 << index)) !== 0);
  return tasks.length > 0
    ? `系统因任务看门狗超时复位，超时任务：${tasks.join("、")}`
    : "系统因任务看门狗超时复位，未记录超时任务";
}

function co2StateSummary(arg0: number, arg1: number): string {
  const online = (arg0 & 0xff) !== 0;
  const known = (arg0 & 0xff00) !== 0;
  if (arg1 !== 0) {
    const reason = co2ErrorReason(arg1);
    return online
      ? `二氧化碳传感器在线，但通信数据异常：${reason}`
      : `二氧化碳传感器已离线：${reason}`;
  }
  if (!known) return "二氧化碳传感器状态尚未确认";
  if (online) return "二氧化碳传感器已连接";
  return "二氧化碳传感器已离线";
}

function co2ErrorReason(code: number): string {
  return ({
    0x0001: "串口接收失败", 0x0002: "串口发送失败", 0x0004: "串口帧接收超时",
    0x0008: "连续 3 秒未收到完整有效数据", 0x0201: "通信缓冲区不足",
    0x0202: "数据帧长度异常", 0x0203: "数据帧校验失败", 0x0204: "参数编号异常",
    0x0205: "收到未知数据帧",
  } as Record<number, string>)[code] ?? "未识别的通信异常";
}

function pressFaultSummary(first: number, second: number, third: number, fourth: number): string {
  if (first !== 0xff) return `按压机构异常：目标深度 ${second} mm，实际深度 ${third} mm`;
  switch (second) {
    case 1: return "启动被拒绝：光耦传感器故障，电机未启动";
    case 2: return "启动被拒绝：光耦传感器离线，电机未启动";
    case 12: return "启动被拒绝：按压电机通信异常，电机未启动";
    case 13: return `启动被拒绝：初始位置不安全（当前 ${fourth} mm），电机未启动`;
    default: return "启动被拒绝，电机未启动";
  }
}

function wirelessStateSummary(arg0: number, arg1: number): string {
  const transport = arg0 & 0xff;
  const target = (arg0 & 0xff00) !== 0;
  const actual = (arg1 & 0xff) !== 0;
  const connected = (arg1 & 0xff00) !== 0;
  const label = ({ 1: "Wi-Fi", 2: "桌面蓝牙", 3: "PO50B血氧仪" } as Record<number, string>)[transport] ?? "无线外设";
  if (connected) return `${label}已连接`;
  if (actual && transport === 3) return `${label}已开启，正在等待血氧仪`;
  if (actual) return `${label}已开启，等待连接`;
  if (target) return `${label}正在启动或恢复`;
  return `${label}已关闭`;
}

function peripheralStateSummary(arg0: number, arg1: number): string {
  const id = arg0 & 0xff;
  const state = (arg0 >> 8) & 0xff;
  const peripheral = ({
    1: "实时时钟", 2: "日志 Flash", 3: "操作屏", 4: "按压电机", 5: "通气风扇",
    6: "气道阀", 7: "A路光耦", 8: "B路光耦", 9: "A路 LED 板", 10: "B路 LED 板",
    11: "电池电量计", 12: "从控板", 13: "二氧化碳传感器", 14: "Wi-Fi", 15: "桌面蓝牙",
    16: "PO50B血氧仪", 17: "蜂鸣器", 18: "有线手柄", 19: "开关机键", 20: "模拟量监测",
  } as Record<number, string>)[id] ?? "外设";
  const stateText = ({
    1: "已初始化", 2: "已上线", 3: "已离线", 4: "已开启", 5: "已关闭", 6: "已连接",
    7: "已断开", 8: "正在工作", 9: "已空闲", 10: "发生故障", 11: "已恢复",
  } as Record<number, string>)[state] ?? "状态异常";
  return state === 10 && arg1 !== 0
    ? `${peripheral}${stateText}，原因 ${arg1}`
    : `${peripheral}${stateText}`;
}

function logStorageFaultSummary(arg0: number, arg1: number): string {
  if ((arg0 & 0x0100) === 0) return "日志 Flash 未响应，请检查芯片供电和连接";
  const lfsError = (arg1 & 0x8000) !== 0 ? arg1 - 0x10000 : arg1;
  switch (lfsError) {
    case -84: return "日志文件系统元数据损坏，已停止持久化并保留现场数据";
    case -5: return "日志 Flash 读取失败，请检查芯片连接";
    case -22: return "日志文件系统配置不匹配，已停止持久化";
    case -12: return "日志文件系统初始化内存不足，已停止持久化";
    default: return "日志文件系统挂载失败，已停止持久化并保留现场数据";
  }
}

function exactBytes(payload: ArrayLike<number>, length: number): Uint8Array {
  const bytes = toBytes(payload);
  if (bytes.length !== length) invalid();
  return bytes;
}

function toBytes(payload: ArrayLike<number>): Uint8Array {
  return payload instanceof Uint8Array ? payload : Uint8Array.from(Array.from(payload));
}

function fixedX10IfValid(value: number, flags: number, bit: number): number | null {
  return flagIsSet(flags, bit) ? value / 10 : null;
}

function valueIfValid(value: number, flags: number, bit: number): number | null {
  return flagIsSet(flags, bit) ? value : null;
}

function flagIsSet(flags: number, bit: number): boolean {
  return (flags & (1 << bit)) !== 0;
}

function optionalFixedX10(value: number): number | null {
  return value === 0xffff ? null : value / 10;
}

function optionalValue(value: number): number | null {
  return value === 0xffff ? null : value;
}

function invalid(): never {
  throw new CprProtocolError("invalid-payload");
}

function validDeviceIpv4(octets: number[]): boolean {
  if (octets.length !== 4) return false;
  if (octets.every((value) => value === 0) || octets.every((value) => value === 255)) {
    return false;
  }
  if (octets[0] === 127 || octets[0] >= 224) return false;
  return !(octets[0] === 169 && octets[1] === 254);
}
