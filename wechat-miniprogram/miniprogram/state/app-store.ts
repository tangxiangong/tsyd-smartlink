import { connectionAlarmHistory } from "../components/realtime-alarm-center/alarm-aggregation";
import { emptyInjectionState, reduceInjection } from "../protocol/injection-protocol";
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
  InfusionPumpTelemetry,
} from "../services/types";
import {
  appendInfusionTextChunk,
  type InfusionTelemetryPatch,
} from "../protocol/infusion-protocol";
import { userFacingErrorText } from "../services/user-facing-error";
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
/** Assigns a fresh identity whenever a device session is established. */
let nextConnectionId = 1;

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
  connectionAlarmHistory.reset(profile.sessionId);
  const session: DeviceSession = {
    connectionId: nextConnectionId++,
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
    injectionTelemetry: profile.profileId === 3 ? emptyInjectionState() : null,
    infusionTelemetry: profile.profileId === 2 ? emptyInfusionTelemetry(status) : null,
    infusionGeneration: null,
    infusionTextAssemblies: {},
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

/**
 * Publishes a storage summary only for the original connection.
 * @param connectionId Connection instance that initiated the storage request.
 * @param status Current state of the storage request.
 * @param info New summary, when available.
 * @returns Whether this connection was still current.
 */
export function setSessionLogStorage(
  connectionId: number,
  status: LogStorageStatus,
  info: LogStorageInfo | null = null,
): boolean {
  const session = snapshot.sessions.find((item) => item.connectionId === connectionId && item.connectionState === "connected");
  if (!session) return false;
  updateSession(session.profile.sessionId, (session) => ({
    ...session,
    logStorage: info ?? session.logStorage,
    logStorageStatus: status,
  }));
  return true;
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

export function getSessionRunState(session: DeviceSession) {
  if (session.profile.profileId === 3) {
    const state = session.injectionTelemetry?.status?.state;
    return state === 0 ? "idle" : state === 1 ? "running" : state === 2 ? "paused" : undefined;
  }
  return session.infusionTelemetry?.runState ?? session.status?.state;
}

export function getAlarmCount(session: DeviceSession): number {
  const runState = session.infusionTelemetry?.runState ?? session.status?.state;
  const faultCode = session.infusionTelemetry?.faultCode ?? session.status?.faultCode ?? 0;
  if (session.profile.profileId === 3) return session.injectionTelemetry?.channels.filter((channel) => channel.live?.connected && (channel.live.alarm ?? 0) !== 0).length ?? 0;
  if (session.profile.profileId === 2) {
    return runState === "fault" || faultCode !== 0 ? 1 : 0;
  }
  return runState === "fault" || faultCode !== 0 ? 1 : 0;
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
  else if (event.type === "injection") {
    snapshot.sessions = snapshot.sessions.map((session) => session.profile.sessionId !== event.sessionId ? session : {
      ...session,
      injectionTelemetry: reduceInjection(session.injectionTelemetry ?? emptyInjectionState(), event.payload),
      lastSync: nowTime(),
      lastSampleAtMs: event.payload.kind === "live" ? Date.now() : session.lastSampleAtMs,
    });
    notify();
  }
  else if (event.type === "infusion") reduceInfusion(event.sessionId, event.payload);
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
    alarmLifecycle: log.alarmLifecycle,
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

function reduceInfusion(sessionId: string, patch: InfusionTelemetryPatch): void {
  updateSession(sessionId, (session) => {
    const generationChanged = patch.generation !== undefined
      && session.infusionGeneration !== null
      && session.infusionGeneration !== undefined
      && patch.generation !== session.infusionGeneration;
    const telemetry = session.infusionTelemetry
      ? generationChanged
        ? resetInfusionGeneration(session.infusionTelemetry)
        : { ...session.infusionTelemetry, programStages: session.infusionTelemetry.programStages.map((stage) => ({ ...stage })) }
      : emptyInfusionTelemetry(session.status);
    const textAssemblies: NonNullable<DeviceSession["infusionTextAssemblies"]> =
      session.infusionTelemetry && !generationChanged
        ? Object.fromEntries(Object.entries(session.infusionTextAssemblies ?? {}).map(([key, value]) => [
            key,
            value ? { total: value.total, bytes: [...value.bytes], received: [...value.received] } : value,
          ]))
        : {};

    if (patch.runState !== undefined) telemetry.runState = patch.runState;
    if (patch.mode !== undefined) telemetry.mode = patch.mode;
    if (patch.specialState !== undefined) telemetry.specialState = patch.specialState;
    if (patch.runtimeSeconds !== undefined) telemetry.runtimeSeconds = patch.runtimeSeconds;
    if (patch.batteryPercent !== undefined) telemetry.batteryPercent = patch.batteryPercent;
    if (patch.faultCode !== undefined) telemetry.faultCode = patch.faultCode;
    if (patch.chargeState !== undefined) telemetry.chargeState = patch.chargeState;
    if (patch.flowRateMlPerHour !== undefined) telemetry.flowRateMlPerHour = patch.flowRateMlPerHour;
    if (patch.dropFactorDropsPerMl !== undefined) telemetry.dropFactorDropsPerMl = patch.dropFactorDropsPerMl;
    if (patch.presetVolumeMl !== undefined) telemetry.presetVolumeMl = patch.presetVolumeMl;
    if (patch.accumulatedVolumeMl !== undefined) telemetry.accumulatedVolumeMl = patch.accumulatedVolumeMl;
    if (patch.remainingTimeSeconds !== undefined) telemetry.remainingTimeSeconds = patch.remainingTimeSeconds;
    if (patch.pressureKpa !== undefined) telemetry.pressureKpa = patch.pressureKpa;
    if (patch.pressureScaleMaxKpa !== undefined) telemetry.pressureScaleMaxKpa = patch.pressureScaleMaxKpa;
    if (patch.heaterSetTemperatureC !== undefined) telemetry.heaterSetTemperatureC = patch.heaterSetTemperatureC;
    if (patch.heaterCurrentTemperatureC !== undefined) telemetry.heaterCurrentTemperatureC = patch.heaterCurrentTemperatureC;
    if (patch.drugConcentrationMgPerMl !== undefined) telemetry.drugConcentrationMgPerMl = patch.drugConcentrationMgPerMl;
    if (patch.doseRateMicrogramsPerKgMinute !== undefined) telemetry.doseRateMicrogramsPerKgMinute = patch.doseRateMicrogramsPerKgMinute;
    if (patch.weightKg !== undefined) telemetry.weightKg = patch.weightKg;
    if (patch.stageDelaySeconds !== undefined) telemetry.stageDelaySeconds = patch.stageDelaySeconds;
    if (patch.currentStage !== undefined) telemetry.currentStage = patch.currentStage + 1;
    if (patch.configuredStages !== undefined) telemetry.configuredStages = patch.configuredStages;
    if (patch.totalInfusionTimeSeconds !== undefined) telemetry.totalInfusionTimeSeconds = patch.totalInfusionTimeSeconds;
    if (patch.infusedTimeSeconds !== undefined) telemetry.infusedTimeSeconds = patch.infusedTimeSeconds;
    if (patch.textChunk) {
      const key = patch.textChunk.kind;
      const appended = appendInfusionTextChunk(textAssemblies[key], patch.textChunk);
      textAssemblies[key] = appended.assembly;
      if (appended.complete) telemetry[key] = appended.text;
    }
    if (patch.programStage) {
      const stage = patch.programStage;
      telemetry.programStages = telemetry.programStages.filter((item) => item.id !== stage.index + 1);
      if (stage.configured) telemetry.programStages.push({
        id: stage.index + 1,
        volumeMl: stage.volumeMl,
        durationSeconds: stage.durationSeconds,
        flowRateMlPerHour: stage.flowRateMlPerHour,
      });
      telemetry.programStages.sort((left, right) => left.id - right.id);
    }
    const status: StatusEvent | null = patch.runState !== undefined
      || patch.runtimeSeconds !== undefined
      || patch.batteryPercent !== undefined
      || patch.faultCode !== undefined
      || patch.chargeState !== undefined
      ? {
          sessionId,
          state: patch.runState ?? session.status?.state ?? telemetry.runState,
          mode: session.status?.mode ?? "unknown",
          runtimeSeconds: patch.runtimeSeconds ?? session.status?.runtimeSeconds ?? telemetry.runtimeSeconds,
          batteryPercent: patch.batteryPercent !== undefined ? patch.batteryPercent : session.status?.batteryPercent ?? telemetry.batteryPercent,
          faultCode: patch.faultCode ?? session.status?.faultCode ?? telemetry.faultCode,
          chargeState: patch.chargeState ?? session.status?.chargeState ?? telemetry.chargeState,
        }
      : session.status;
    return {
      ...session,
      status,
      infusionTelemetry: telemetry,
      infusionGeneration: patch.generation ?? session.infusionGeneration ?? null,
      infusionTextAssemblies: textAssemblies,
      lastSync: nowTime(),
    };
  });
}

function emptyInfusionTelemetry(status: StatusEvent | null = null): InfusionPumpTelemetry {
  return {
    runState: status?.state ?? "idle",
    mode: "volume",
    specialState: null,
    runtimeSeconds: status?.runtimeSeconds ?? 0,
    batteryPercent: status?.batteryPercent ?? null,
    faultCode: status?.faultCode ?? 0,
    chargeState: status?.chargeState ?? "notCharging",
    flowRateMlPerHour: 0,
    dropFactorDropsPerMl: 0,
    presetVolumeMl: 0,
    accumulatedVolumeMl: 0,
    remainingTimeSeconds: null,
    pressureKpa: null,
    pressureScaleMaxKpa: 0,
    infusionSetBrand: "",
    heaterSetTemperatureC: null,
    heaterCurrentTemperatureC: null,
    drugConcentrationMgPerMl: null,
    doseRateMicrogramsPerKgMinute: null,
    weightKg: null,
    drug: "",
    stageDelaySeconds: null,
    currentStage: 0,
    configuredStages: 0,
    totalInfusionTimeSeconds: null,
    infusedTimeSeconds: null,
    programStages: [],
  };
}

function resetInfusionGeneration(current: InfusionPumpTelemetry): InfusionPumpTelemetry {
  return {
    ...current,
    infusionSetBrand: "",
    drugConcentrationMgPerMl: null,
    doseRateMicrogramsPerKgMinute: null,
    weightKg: null,
    drug: "",
    stageDelaySeconds: null,
    currentStage: 0,
    configuredStages: 0,
    totalInfusionTimeSeconds: null,
    infusedTimeSeconds: null,
    programStages: [],
  };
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
    time: storedTime(log.dateYyyymmdd, log.timestampSec, log.profileId),
    level: log.level,
    module: log.module,
    event: log.eventName,
    summary: log.summary,
    integrity: log.profileId === 3 ? "需复核" : "已校验",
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

function storedTime(dateValue: number, timestamp: number, profileId?: number): string {
  if (timestamp < 0 || !Number.isFinite(timestamp)) return "--";
  if (profileId === 2 || profileId === 3) {
    if (!Number.isInteger(timestamp) || timestamp > 86_399) return "--";
    const seconds = Math.trunc(timestamp);
    const hours = Math.floor(seconds / 3_600);
    const minutes = Math.floor(seconds / 60) % 60;
    const remainder = seconds % 60;
    return [hours, minutes, remainder].map((part) => String(part).padStart(2, "0")).join(":");
  }
  if (dateValue === 0 || timestamp === 0) return "--";
  const date = new Date(timestamp * 1_000);
  return Number.isNaN(date.getTime()) ? "--" : formatTime(date);
}
