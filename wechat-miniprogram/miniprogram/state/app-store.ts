import type {
  AppSnapshot,
  BleDevice,
  ConnectionKind,
  ConnectionState,
  DeviceProfile,
  DeviceSession,
  HistoricalLogRecord,
  LogEvent,
  LogStorageInfo,
  LogStorageStatus,
  MachineLog,
  StatusEvent,
  StreamSampleEvent,
  TargetsEvent,
  TrendPoint,
} from "../services/types";
import { userFacingErrorText } from "../services/user-facing-error";
import {
  INFUSION_PUMP_DEFAULT_MODEL,
  INFUSION_PUMP_LOCAL_SESSION_ID,
  MOCK_INFUSION_TELEMETRY,
  createInfusionPumpMockLogs,
} from "../services/infusion-pump";
import { subscribeTransportEvents, type TransportEvent } from "../transports/transport-events";

type Listener = (snapshot: AppSnapshot) => void;
const listeners = new Set<Listener>();
const snapshot: AppSnapshot = {
  sessions: [],
  activeSessionId: null,
  devices: [],
  connectionKind: "bluetooth",
  connectionState: "disconnected",
  connectionError: "",
  sessionNotice: "",
};

let hydrated = false;

export function hydrateAppStore(): void {
  if (hydrated) return;
  hydrated = true;
  subscribeTransportEvents(handleTransportEvent);
  notify();
}

export function subscribeAppStore(listener: Listener): () => void {
  listeners.add(listener);
  listener(getAppSnapshot());
  return () => listeners.delete(listener);
}

export function getAppSnapshot(): AppSnapshot {
  return {
    ...snapshot,
    sessions: snapshot.sessions.map(cloneSession),
    devices: snapshot.devices.map((device) => ({ ...device })),
  };
}

export function setConnectionKind(connectionKind: ConnectionKind): void {
  snapshot.connectionKind = connectionKind;
  snapshot.connectionError = "";
  notify();
}

export function setConnectionState(connectionState: ConnectionState, error = ""): void {
  snapshot.connectionState = connectionState;
  snapshot.connectionError = error;
  if (connectionState !== "disconnected") snapshot.sessionNotice = "";
  notify();
}

export function clearSessionNotice(): void {
  if (!snapshot.sessionNotice) return;
  snapshot.sessionNotice = "";
  notify();
}

export function setDiscoveredDevices(devices: BleDevice[]): void {
  snapshot.devices = devices;
  snapshot.connectionState = "disconnected";
  snapshot.connectionError = "";
  notify();
}

export function setActiveSession(sessionId: string | null): void {
  snapshot.activeSessionId = sessionId;
  notify();
}

export function addSession(profile: DeviceProfile, status: StatusEvent | null = null): void {
  const session: DeviceSession = {
    profile,
    connectionState: "connected",
    status,
    sample: null,
    targets: null,
    points: [],
    liveLogs: [],
    storedLogs: [],
    logStorage: null,
    logStorageStatus: "loading",
    lastSync: status ? nowTime() : "--",
    lastSampleAtMs: null,
    lastPulseOxSampleAtMs: null,
    infusionTelemetry: null,
  };
  snapshot.sessions = [
    ...snapshot.sessions.filter((item) => item.profile.sessionId !== profile.sessionId),
    session,
  ];
  snapshot.activeSessionId = profile.sessionId;
  snapshot.connectionState = "connected";
  snapshot.connectionError = "";
  snapshot.sessionNotice = "";
  notify();
}

export function openInfusionPumpPreviewSession(): void {
  const existing = snapshot.sessions.find(
    (session) => session.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID,
  );
  if (existing) {
    snapshot.activeSessionId = existing.profile.sessionId;
    notify();
    return;
  }

  const profile: DeviceProfile = {
    sessionId: INFUSION_PUMP_LOCAL_SESSION_ID,
    transport: "bluetooth",
    address: INFUSION_PUMP_LOCAL_SESSION_ID,
    alias: "输液泵",
    advertisedName: INFUSION_PUMP_DEFAULT_MODEL,
    protocolVersion: "",
    profileId: 0,
    firmware: "",
    productNumber: null,
  };
  const logs = createInfusionPumpMockLogs();
  const session: DeviceSession = {
    profile,
    connectionState: "connected",
    status: null,
    sample: null,
    targets: null,
    points: [],
    liveLogs: logs.filter((log) => log.source === "realtime"),
    storedLogs: logs.filter((log) => log.source !== "realtime"),
    logStorage: null,
    logStorageStatus: "ready",
    lastSync: "10:33:00",
    lastSampleAtMs: null,
    lastPulseOxSampleAtMs: null,
    infusionTelemetry: {
      ...MOCK_INFUSION_TELEMETRY,
      programStages: MOCK_INFUSION_TELEMETRY.programStages.map((stage) => ({ ...stage })),
    },
  };
  snapshot.sessions = [...snapshot.sessions, session];
  snapshot.activeSessionId = profile.sessionId;
  notify();
}

export function removeSession(sessionId: string): void {
  snapshot.sessions = snapshot.sessions.filter((session) => session.profile.sessionId !== sessionId);
  if (snapshot.activeSessionId === sessionId) {
    snapshot.activeSessionId = snapshot.sessions[0]?.profile.sessionId ?? null;
  }
  snapshot.connectionState = snapshot.sessions.length > 0 ? "connected" : "disconnected";
  notify();
}

export function mergeSessionHistory(sessionId: string, records: HistoricalLogRecord[]): void {
  const machineLogs = records.map(historicalLogToMachineLog);
  updateSession(sessionId, (session) => {
    const liveIds = new Set(session.liveLogs.map((log) => log.id));
    return {
      ...session,
      storedLogs: [
        ...machineLogs.filter((log) => !liveIds.has(log.id)),
        ...session.storedLogs,
      ].slice(0, 50),
    };
  });
}

export function setSessionLogStorage(
  sessionId: string,
  status: LogStorageStatus,
  info: LogStorageInfo | null = null,
): void {
  updateSession(sessionId, (session) => ({
    ...session,
    logStorage: info ?? session.logStorage,
    logStorageStatus: status,
  }));
}

export function getSessionLogs(session: DeviceSession): MachineLog[] {
  const seen = new Set<string>();
  return [...session.liveLogs, ...session.storedLogs]
    .filter((log) => {
      if (seen.has(log.id)) return false;
      seen.add(log.id);
      return true;
    })
    .slice(0, 200);
}

export function getAlarmCount(session: DeviceSession): number {
  const logCount = session.liveLogs.filter((log) => log.level === "WARN" || log.level === "ERROR").length;
  const runState = session.infusionTelemetry?.runState ?? session.status?.state;
  return logCount + (runState === "fault" ? 1 : 0);
}

function handleTransportEvent(event: TransportEvent): void {
  if (event.type === "disconnected") {
    removeSession(event.sessionId);
    snapshot.sessionNotice = sessionDisconnectNotice(event.reason);
    notify();
    return;
  }
  if (event.type === "error") {
    Object.assign(snapshot, reduceTransportErrorState(snapshot, event));
    notify();
    return;
  }
  if (event.type === "status") reduceStatus(event.payload);
  else if (event.type === "sample") reduceSample(event.payload);
  else if (event.type === "targets") reduceTargets(event.payload);
  else if (event.type === "log") reduceLog(event.payload);
}

export function sessionDisconnectNotice(reason?: string): string {
  if (reason === "shutdown") return "设备已关机。";
  if (reason === "bluetoothDisabled") return "设备蓝牙已关闭。";
  if (reason === "wifiDisabled") return "设备 Wi-Fi 已关闭。";
  if (reason === "radioRestart") return "设备无线模块正在重启，请稍后重新连接。";
  if (reason === "linkLost") return "设备连接已中断，请重新连接。";
  return "设备已断开。";
}

export function reduceTransportErrorState(
  current: AppSnapshot,
  event: Extract<TransportEvent, { type: "error" }>,
): AppSnapshot {
  const next: AppSnapshot = {
    ...current,
    sessions: current.sessions.map(cloneSession),
    devices: current.devices.map((device) => ({ ...device })),
    connectionError: userFacingErrorText(event.message, "general"),
  };

  if (event.sessionId && event.fatal) {
    next.sessions = next.sessions.filter(
      (session) => session.profile.sessionId !== event.sessionId,
    );
    if (next.activeSessionId === event.sessionId) {
      next.activeSessionId = next.sessions[0]?.profile.sessionId ?? null;
    }
    const hasConnectedSession = next.sessions.some(
      (session) => session.connectionState === "connected",
    );
    next.connectionState = hasConnectedSession ? "connected" : "failed";
    if (hasConnectedSession) next.sessionNotice = next.connectionError;
  } else if (event.sessionId) {
    next.sessionNotice = next.connectionError;
  } else {
    next.connectionState = "failed";
  }

  return next;
}

/**
 * Wi-Fi telemetry arrives on its own cadence, so a status frame that outlives the
 * last sample by this much means the stream stopped rather than went quiet.
 */
export const WIFI_SAMPLE_STALE_AFTER_MS = 2_000;
/**
 * The pulse oximeter reports far less often than the other sensors. Keep its last
 * reading visible for this long so unrelated sensor frames do not blank it out.
 */
export const WIFI_PULSE_OX_STALE_AFTER_MS = 10_000;

export function reduceSessionStatus(
  session: DeviceSession,
  status: StatusEvent,
  receivedAtMs: number,
): DeviceSession {
  let current = isWifiSampleStale(session, status.sessionId, receivedAtMs) ? null : session.sample;
  if (
    current !== null &&
    isWifiSession(status.sessionId) &&
    !isWifiPulseOxFresh(session, receivedAtMs)
  ) {
    current = { ...current, spo2Percent: null, pulseRateBpm: null };
  }
  const continuingRun = session.status?.state === "running" && status.state === "running";
  return {
    ...session,
    status,
    sample: continuingRun ? current : retainAuxiliarySensors(current),
    lastSync: nowTime(),
  };
}

export function reduceSessionSample(
  session: DeviceSession,
  sample: StreamSampleEvent,
  receivedAtMs: number,
): DeviceSession {
  const running = session.status?.state === "running";
  const incoming = running
    ? sample
    : { ...sample, depthMm: null, rateBpm: null, tidalVolumeMl: null };
  const hasIncomingPulseOx = isReading(incoming.spo2Percent) || isReading(incoming.pulseRateBpm);
  const normalized =
    isWifiSession(sample.sessionId) && !hasIncomingPulseOx && isWifiPulseOxFresh(session, receivedAtMs)
      ? {
          ...incoming,
          spo2Percent: session.sample?.spo2Percent ?? null,
          pulseRateBpm: session.sample?.pulseRateBpm ?? null,
        }
      : incoming;
  const hasAuxiliary = [
    normalized.etco2Mmhg,
    normalized.respirationRateBpm,
    normalized.spo2Percent,
    normalized.pulseRateBpm,
  ]
    .some(isReading);
  const hasChartReading = [
    normalized.depthMm,
    normalized.rateBpm,
    normalized.tidalVolumeMl,
    normalized.etco2Mmhg,
  ].some(isReading);
  return {
    ...session,
    sample: running || hasAuxiliary ? normalized : null,
    lastSampleAtMs: receivedAtMs,
    lastPulseOxSampleAtMs: hasIncomingPulseOx ? receivedAtMs : session.lastPulseOxSampleAtMs,
    points: hasChartReading
      ? [
          ...session.points.slice(-59),
          buildTrendPoint(normalized, session.targets, session.points[session.points.length - 1]),
        ]
      : session.points,
    lastSync: nowTime(),
  };
}

function isWifiSession(sessionId: string): boolean {
  return sessionId.startsWith("wifi:");
}

function isWifiSampleStale(
  session: DeviceSession,
  sessionId: string,
  receivedAtMs: number,
): boolean {
  return (
    isWifiSession(sessionId) &&
    session.lastSampleAtMs !== null &&
    receivedAtMs - session.lastSampleAtMs > WIFI_SAMPLE_STALE_AFTER_MS
  );
}

function isWifiPulseOxFresh(session: DeviceSession, receivedAtMs: number): boolean {
  return (
    session.lastPulseOxSampleAtMs !== null &&
    receivedAtMs - session.lastPulseOxSampleAtMs <= WIFI_PULSE_OX_STALE_AFTER_MS
  );
}

function reduceStatus(status: StatusEvent): void {
  const receivedAtMs = Date.now();
  updateSession(status.sessionId, (session) =>
    reduceSessionStatus(session, status, receivedAtMs),
  );
}

function reduceSample(sample: StreamSampleEvent): void {
  const receivedAtMs = Date.now();
  updateSession(sample.sessionId, (session) =>
    reduceSessionSample(session, sample, receivedAtMs),
  );
}

function reduceTargets(targets: TargetsEvent): void {
  updateSession(targets.sessionId, (session) => ({ ...session, targets, lastSync: nowTime() }));
}

function reduceLog(log: LogEvent): void {
  const receivedAt = new Date();
  const machineLog: MachineLog = {
    id: `device-log-${receivedAt.getTime()}-${log.code}-${log.arg0}-${log.arg1}`,
    date: formatDate(receivedAt),
    time: formatTime(receivedAt, true),
    level: log.level,
    module: log.module,
    event: log.eventName,
    summary: log.summary,
    integrity: "需复核",
    source: "realtime",
    deviceEvent: {
      code: log.code,
      arg0: log.arg0,
      arg1: log.arg1,
    },
  };
  updateSession(log.sessionId, (session) => ({
    ...session,
    liveLogs: [machineLog, ...session.liveLogs].slice(0, 200),
    lastSync: nowTime(),
  }));
}

function updateSession(
  sessionId: string,
  reducer: (session: DeviceSession) => DeviceSession,
): void {
  let changed = false;
  snapshot.sessions = snapshot.sessions.map((session) => {
    if (session.profile.sessionId !== sessionId) return session;
    changed = true;
    return reducer(session);
  });
  if (changed) notify();
}

function retainAuxiliarySensors(sample: StreamSampleEvent | null): StreamSampleEvent | null {
  if (
    !sample ||
    ![
      sample.etco2Mmhg,
      sample.respirationRateBpm,
      sample.spo2Percent,
      sample.pulseRateBpm,
    ].some(isReading)
  ) {
    return null;
  }
  return { ...sample, depthMm: null, rateBpm: null, tidalVolumeMl: null };
}

function buildTrendPoint(
  sample: StreamSampleEvent,
  targets: TargetsEvent | null,
  previous?: TrendPoint,
): TrendPoint {
  return {
    minute: formatTime(new Date()),
    depth: sample.depthMm,
    rate: sample.rateBpm,
    tidalVolume: sample.tidalVolumeMl,
    etco2: sample.etco2Mmhg,
    targetDepth: targets === null ? previous?.targetDepth ?? null : targets.targetDepthMm,
    targetRate: targets === null ? previous?.targetRate ?? null : targets.targetRateBpm,
    targetTidalVolume:
      targets === null ? previous?.targetTidalVolume ?? null : targets.targetTidalVolumeMl,
    anomaly: sample.flags === 0 ? undefined : `标志 0x${sample.flags.toString(16).toUpperCase()}`,
  };
}

export function historicalLogToMachineLog(log: HistoricalLogRecord): MachineLog {
  return {
    id: `stored-${log.dateYyyymmdd}-${log.recordIndex}`,
    date: storedDate(log.dateYyyymmdd),
    time: storedTime(log.dateYyyymmdd, log.timestampSec),
    level: log.level,
    module: log.module,
    event: log.eventName,
    summary: log.summary,
    integrity: "已校验",
    source: "stored",
    history: {
      dateYyyymmdd: log.dateYyyymmdd,
      recordIndex: log.recordIndex,
      timestampSec: log.timestampSec,
    },
    deviceEvent: {
      code: log.code,
      arg0: log.arg0,
      arg1: log.arg1,
    },
  };
}

function cloneSession(session: DeviceSession): DeviceSession {
  return {
    ...session,
    profile: { ...session.profile },
    status: session.status ? { ...session.status } : null,
    sample: session.sample ? { ...session.sample } : null,
    targets: session.targets ? { ...session.targets } : null,
    points: session.points.map((point) => ({ ...point })),
    liveLogs: session.liveLogs.map((log) => ({ ...log })),
    storedLogs: session.storedLogs.map((log) => ({ ...log })),
    logStorage: session.logStorage ? { ...session.logStorage } : null,
    infusionTelemetry: session.infusionTelemetry
      ? {
          ...session.infusionTelemetry,
          programStages: session.infusionTelemetry.programStages.map((stage) => ({ ...stage })),
        }
      : null,
  };
}

function notify(): void {
  const next = getAppSnapshot();
  listeners.forEach((listener) => listener(next));
}

function isReading(value: number | null): boolean {
  return value !== null && Number.isFinite(value);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function nowTime(): string {
  return formatTime(new Date());
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(date: Date, milliseconds = false): string {
  const base = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return milliseconds ? `${base}.${String(date.getMilliseconds()).padStart(3, "0")}` : base;
}

function storedDate(value: number): string {
  if (value === 0) return "--";
  const raw = String(value).padStart(8, "0");
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function storedTime(dateValue: number, timestamp: number): string {
  if (dateValue === 0 || timestamp === 0) return "--";
  const date = new Date(timestamp * 1_000);
  return Number.isNaN(date.getTime()) ? "--" : formatTime(date);
}
