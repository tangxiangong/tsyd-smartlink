import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RealtimePage from "$lib/components/RealtimePage";
import LogsPage from "$lib/components/LogsPage";
import DevicePage from "$lib/components/DevicePage";
import AppIcon from "$lib/components/AppIcon";
import BatteryIndicator from "$lib/components/BatteryIndicator";
import { localizeCprLog } from "$lib/cpr-log-i18n";
import { useI18n } from "$lib/i18n-react";
import { buildTelemetryTrendPoint } from "$lib/telemetry";
import { cprAlarmLevel, describeCprFault } from "$lib/cpr-faults";
import { CPR_MODEL_NAME } from "$lib/device-identification";
import { getBleBattery, loadBleHistoryPage, loadBleLogStorage } from "$lib/ble-client";
import { getWifiBattery, loadWifiHistoryPage, loadWifiLogStorage } from "$lib/wifi-client";
import {
  countMatchingHistoryRecords,
  historicalLogToMachineLog,
  historyFiltersActive,
  loadMatchingHistoryPage,
  machineLogMatchesKeyword,
} from "$lib/historical-logs";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
import { translate, type Locale } from "$lib/i18n";
import { AlarmLifecycle } from "$lib/types";
import type { BatteryDetails, BleStatusEvent, HistoryCursor, HistoryFilters, HistoryPage, LogStorageInfo, MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
import type { DeviceEvent, DeviceModule, DeviceModuleUpdate, DeviceModuleViewProps, DeviceSummary, LogStorageStatus } from "$lib/device-kernel/types";

type CprModuleState = {
  status: Extract<DeviceEvent, { type: "status" }>["payload"] | null;
  sample: Extract<DeviceEvent, { type: "sample" }>["payload"] | null;
  lastSampleAtMs: number | null;
  lastPulseOxSampleAtMs: number | null;
  targets: Extract<DeviceEvent, { type: "targets" }>["payload"] | null;
  points: TrendPoint[];
  liveLogs: MachineLog[];
  storedLogs: MachineLog[];
  logStorage: LogStorageInfo | null;
  logStorageStatus: LogStorageStatus;
  lastSync: string;
};

export const CPR_WIFI_SAMPLE_STALE_AFTER_MS = 2_000;
export const CPR_WIFI_PULSE_OX_STALE_AFTER_MS = 10_000;
export const HISTORY_PAGE_SIZE = 10;
export const HISTORY_EXPORT_BATCH_SIZE = 50;
let nextHistoryRequestId = 1;

function allocateHistoryRequestId() {
  const requestId = nextHistoryRequestId;
  nextHistoryRequestId += 1;
  return requestId;
}

export function historyTotalPages(totalRecords: number | null | undefined) {
  return Math.max(1, Math.ceil(Math.max(0, totalRecords ?? 0) / HISTORY_PAGE_SIZE));
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function formatDate(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function formatChartTime(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function nowTime(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function initialState(): CprModuleState {
  return {
    status: null,
    sample: null,
    lastSampleAtMs: null,
    lastPulseOxSampleAtMs: null,
    targets: null,
    points: [],
    liveLogs: [],
    storedLogs: [],
    logStorage: null,
    logStorageStatus: "loading",
    lastSync: "--",
  };
}

function isCprState(value: unknown): value is CprModuleState {
  return typeof value === "object"
    && value !== null
    && "points" in value
    && "liveLogs" in value
    && "storedLogs" in value;
}

export function cprPulseOxReadings(value: unknown) {
  const sample = isCprState(value) ? value.sample : null;
  const spo2Percent = sample?.spo2Percent ?? null;
  const pulseRateBpm = sample?.pulseRateBpm ?? null;
  if (spo2Percent === null && pulseRateBpm === null) return null;
  return { spo2Percent, pulseRateBpm };
}

function summary(state: CprModuleState): DeviceSummary {
  const hasStatusFault = state.status?.state === "fault";
  const liveAlarmCount = state.liveLogs.filter((log) => log.level === "WARN" || log.level === "ERROR").length;
  return {
    runState: state.status?.state ?? "unknown",
    batteryPercent: state.status?.batteryPercent ?? null,
    alarmCount: liveAlarmCount + (hasStatusFault ? 1 : 0),
    lastSync: state.lastSync ?? "--",
  };
}

function isWifiSampleStale(
  state: CprModuleState,
  sessionId: string,
  receivedAt: Date,
) {
  return sessionId.startsWith("wifi:")
    && state.lastSampleAtMs != null
    && receivedAt.getTime() - state.lastSampleAtMs > CPR_WIFI_SAMPLE_STALE_AFTER_MS;
}

function isWifiPulseOxSampleFresh(
  state: CprModuleState,
  sessionId: string,
  receivedAt: Date,
) {
  return sessionId.startsWith("wifi:")
    && state.lastPulseOxSampleAtMs != null
    && receivedAt.getTime() - state.lastPulseOxSampleAtMs <= CPR_WIFI_PULSE_OX_STALE_AFTER_MS;
}

function clearPulseOxReadings(sample: CprModuleState["sample"]) {
  if (sample === null) return null;
  return { ...sample, spo2Percent: null, pulseRateBpm: null };
}

const combinedLogsCache = new WeakMap<
  MachineLog[],
  WeakMap<MachineLog[], MachineLog[]>
>();

function combinedLogs(state: CprModuleState): MachineLog[] {
  const cachedByStored = combinedLogsCache.get(state.liveLogs);
  const cached = cachedByStored?.get(state.storedLogs);
  if (cached) return cached;

  const seen = new Set<string>();
  const combined = [...state.liveLogs, ...state.storedLogs]
    .filter((log) => {
      if (seen.has(log.id)) return false;
      seen.add(log.id);
      return true;
    })
    .slice(0, 200);
  const nextByStored = cachedByStored ?? new WeakMap<MachineLog[], MachineLog[]>();
  nextByStored.set(state.storedLogs, combined);
  if (!cachedByStored) combinedLogsCache.set(state.liveLogs, nextByStored);
  return combined;
}

export function reduceCprState(value: unknown, event: DeviceEvent): DeviceModuleUpdate {
  const state = isCprState(value) ? value : initialState();

  if (event.type === "infusion" || event.type === "injection") return { state, summary: summary(state) };

  if (event.type === "status") {
    let currentSample = isWifiSampleStale(state, event.payload.sessionId, event.receivedAt)
      ? null
      : state.sample;
    if (currentSample !== null
      && event.payload.sessionId.startsWith("wifi:")
      && !isWifiPulseOxSampleFresh(state, event.payload.sessionId, event.receivedAt)) {
      currentSample = clearPulseOxReadings(currentSample);
    }
    const continuingRun = state.status?.state === "running" && event.payload.state === "running";
    const hasSensorReading = currentSample !== null && [
      currentSample.etco2Mmhg,
      currentSample.respirationRateBpm,
      currentSample.spo2Percent,
      currentSample.pulseRateBpm,
    ].some((reading) => reading != null && Number.isFinite(reading));
    const sensorOnlySample = hasSensorReading && currentSample !== null
      ? {
          ...currentSample,
          depthMm: null,
          rateBpm: null,
          tidalVolumeMl: null,
        }
      : null;
    const next = {
      ...state,
      status: event.payload,
      sample: continuingRun ? currentSample : sensorOnlySample,
      lastSync: nowTime(event.receivedAt),
    };
    return { state: next, summary: summary(next) };
  }

  if (event.type === "targets") {
    const next = { ...state, targets: event.payload, lastSync: nowTime(event.receivedAt) };
    return { state: next, summary: summary(next) };
  }

  if (event.type === "sample") {
    const running = state.status?.state === "running";
    const incomingSample = running
      ? event.payload
      : {
          ...event.payload,
          depthMm: null,
          rateBpm: null,
          tidalVolumeMl: null,
        };
    const hasIncomingPulseOx = incomingSample.spo2Percent != null
      || incomingSample.pulseRateBpm != null;
    const canReusePulseOx = isWifiPulseOxSampleFresh(
      state,
      event.payload.sessionId,
      event.receivedAt,
    );
    const normalizedSample = event.payload.sessionId.startsWith("wifi:")
      && !hasIncomingPulseOx
      && canReusePulseOx
      ? {
          ...incomingSample,
          spo2Percent: state.sample?.spo2Percent ?? null,
          pulseRateBpm: state.sample?.pulseRateBpm ?? null,
        }
      : incomingSample;
    const hasSensorReading = [
      normalizedSample.etco2Mmhg,
      normalizedSample.respirationRateBpm,
      normalizedSample.spo2Percent,
      normalizedSample.pulseRateBpm,
    ].some((value) => value != null && Number.isFinite(value));
    const hasActualReading = [
      normalizedSample.depthMm,
      normalizedSample.rateBpm,
      normalizedSample.tidalVolumeMl,
      normalizedSample.etco2Mmhg,
    ]
      .some((value) => value != null && Number.isFinite(value));
    const next = {
      ...state,
      sample: running || hasSensorReading ? normalizedSample : null,
      lastSampleAtMs: event.receivedAt.getTime(),
      lastPulseOxSampleAtMs: hasIncomingPulseOx
        ? event.receivedAt.getTime()
        : state.lastPulseOxSampleAtMs,
      points: hasActualReading ? [
        ...state.points.slice(-59),
        buildTelemetryTrendPoint({
          minute: formatChartTime(event.receivedAt),
          sample: normalizedSample,
          targets: state.targets,
          previous: state.points[state.points.length - 1],
        }),
      ] : state.points,
      lastSync: nowTime(event.receivedAt),
    };
    return { state: next, summary: summary(next) };
  }

  if (event.type === "history") {
    const existingIds = new Set([...state.liveLogs, ...state.storedLogs].map((log) => log.id));
    const next = {
      ...state,
      storedLogs: [
        ...event.payload.filter((log) => !existingIds.has(log.id)),
        ...state.storedLogs,
      ].slice(0, 50),
      lastSync: nowTime(event.receivedAt),
    };
    return { state: next, summary: summary(next) };
  }

  if (event.type === "log-storage") {
    // loading 是本地发起的，failed 意味着设备没有应答；两者都不算一次同步。
    const next = {
      ...state,
      logStorage: event.payload.info ?? state.logStorage,
      logStorageStatus: event.payload.status,
      lastSync: event.payload.status === "ready" ? nowTime(event.receivedAt) : state.lastSync,
    };
    return { state: next, summary: summary(next) };
  }

  const log = event.payload;
  const next = {
    ...state,
    liveLogs: [
      {
        id: `device-log-${event.receivedAt.getTime()}-${log.code}-${log.arg0}-${log.arg1}`,
        date: formatDate(event.receivedAt),
        time: formatTime(event.receivedAt),
        level: log.level,
        module: log.module,
        event: log.eventName,
        summary: log.summary,
        integrity: "需复核" as const,
        source: "realtime" as const,
        alarmLifecycle: log.alarmLifecycle,
        deviceEvent: {
          code: log.code,
          arg0: log.arg0,
          arg1: log.arg1,
        },
      },
      ...state.liveLogs,
    ].slice(0, 200),
    lastSync: nowTime(event.receivedAt),
  };
  return { state: next, summary: summary(next) };
}

export function refreshCprState(value: unknown, receivedAt: Date): DeviceModuleUpdate {
  const state = isCprState(value) ? value : initialState();
  if (state.sample === null
    || !isWifiSampleStale(
      state,
      state.sample.sessionId,
      receivedAt,
    )) {
    return { state, summary: summary(state) };
  }
  const next = { ...state, sample: null };
  return { state: next, summary: summary(next) };
}

export function createCprCurrentAlarm(
  faultCode: number,
  lastSync: string,
  locale: Locale,
  receivedAt = new Date(),
): MachineLog | null {
  if (faultCode === 0) return null;
  const fault = describeCprFault(faultCode, (key, values) => translate(locale, key, values));
  return {
    id: `cpr-current-alarm-${faultCode}`,
    date: receivedAt.toLocaleDateString("zh-CN"),
    time: lastSync,
    level: cprAlarmLevel(faultCode),
    module: locale === "zh-CN" ? "心肺复苏机" : "CPR Device",
    event: fault.title,
    summary: locale === "zh-CN" ? `当前设备报警：${fault.title}` : `Active device alarm: ${fault.title}`,
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: faultCode, arg0: 0, arg1: 0 },
  };
}

function formatValue(value: number | null, fractionDigits = 1) {
  if (value === null || Number.isNaN(value)) return "--";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(fractionDigits).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

export function shouldShowCprComparison(state: BleStatusEvent["state"] | null | undefined) {
  return state === "running" || state === "paused";
}

export function shouldShowCprMode(state: BleStatusEvent["state"] | null | undefined) {
  return state === "running" || state === "paused";
}

export function historyTargetPage(
  action: "reset" | "next" | "previous" | number,
  currentPage: number,
  totalPages: number | null,
) {
  const requestedPage = typeof action === "number"
    ? action
    : action === "next"
      ? currentPage + 1
      : action === "previous"
        ? currentPage - 1
        : 1;
  return Math.max(1, totalPages == null ? requestedPage : Math.min(requestedPage, totalPages));
}

function CprView({
  profile,
  connectionState,
  state: rawState,
  onDisconnect,
  disconnecting,
}: DeviceModuleViewProps) {
  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<"monitor" | "device" | "logs">("monitor");
  const [batteryDetails, setBatteryDetails] = useState<BatteryDetails | null>(null);
  const [batteryLoading, setBatteryLoading] = useState(false);
  const [batteryError, setBatteryError] = useState<string | null>(null);
  const batteryRequestGeneration = useRef(0);
  // 手动刷新的结果覆盖内核里连接时拉到的那份；两者都为空时回落到内核状态。
  const [logStorageOverride, setLogStorageOverride] = useState<LogStorageInfo | null>(null);
  const [logStorageStatusOverride, setLogStorageStatusOverride] = useState<LogStorageStatus | null>(null);
  const [logStorageError, setLogStorageError] = useState<string | null>(null);
  const logStorageGeneration = useRef(0);
  const [historyLogs, setHistoryLogs] = useState<MachineLog[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyQueryingPage, setHistoryQueryingPage] = useState(1);
  const [historyNextCursor, setHistoryNextCursor] = useState<HistoryCursor | null>(null);
  const [historyTotalPageCount, setHistoryTotalPageCount] = useState<number | null>(1);
  const [historyTotalRecordCount, setHistoryTotalRecordCount] = useState<number | null>(null);
  const [historyCountLoading, setHistoryCountLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  const historyGeneration = useRef(0);
  const state = isCprState(rawState) ? rawState : initialState();
  const storedLogCount = (logStorageOverride ?? state.logStorage)?.totalRecords ?? null;

  const loadBattery = useCallback(async () => {
    const generation = ++batteryRequestGeneration.current;
    setBatteryLoading(true);
    setBatteryError(null);
    setBatteryDetails(null);
    try {
      const details = profile.transport === "bluetooth"
        ? await getBleBattery(profile.address)
        : await getWifiBattery(profile.address);
      if (batteryRequestGeneration.current === generation) setBatteryDetails(details);
    } catch (error) {
      if (batteryRequestGeneration.current === generation) {
        void recordUiErrorDiagnosticEvent("batteryRead", error);
        setBatteryError(userFacingErrorText(locale, error, "batteryRead"));
      }
    } finally {
      if (batteryRequestGeneration.current === generation) setBatteryLoading(false);
    }
  }, [locale, profile.address, profile.transport]);

  const loadHistoryChunk = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    pageSize: number,
  ) => {
    const requestId = allocateHistoryRequestId();
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(
          profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE,
        )
      : await loadWifiHistoryPage(
          profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE,
        );
    const logs = result.records
      .map(historicalLogToMachineLog)
      .map((log) => localizeCprLog(log, locale))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor };
  }, [locale, profile.address, profile.transport]);

  const queryHistory = useCallback(async (
    filters: HistoryFilters,
    action: "reset" | "next" | "previous" | number,
  ) => {
    const targetPage = historyTargetPage(action, historyPage, historyTotalPageCount);
    if (action === "next" && historyNextCursor) historyCursors.current[targetPage - 1] = historyNextCursor;
    if (action === "reset") historyCursors.current = [null];
    const generation = ++historyGeneration.current;
    setHistoryQueryingPage(targetPage);
    setHistoryLoading(true);
    setHistoryError(null);
    if (action === "reset") {
      setHistoryLogs([]);
      setHistoryNextCursor(null);
      setHistoryPage(1);
      setHistoryCountLoading(false);
      setHistoryTotalRecordCount(historyFiltersActive(filters) ? null : storedLogCount);
      setHistoryTotalPageCount(historyFiltersActive(filters) ? null : historyTotalPages(storedLogCount));
    }
    try {
      let cursor = historyCursors.current[targetPage - 1];
      if (cursor === undefined) {
        let cachedPageIndex = historyCursors.current.length - 1;
        let walkingCursor = historyCursors.current[cachedPageIndex] ?? null;
        while (cachedPageIndex < targetPage - 1) {
          // Page 1 legitimately starts with a null cursor. A null cursor after
          // any loaded page means the device has no further history.
          if (cachedPageIndex > 0 && walkingCursor === null) break;
          const skipped = await loadMatchingHistoryPage(
            walkingCursor,
            HISTORY_PAGE_SIZE,
            (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
          );
          if (historyGeneration.current !== generation) return;
          cachedPageIndex += 1;
          walkingCursor = skipped.nextCursor;
          historyCursors.current[cachedPageIndex] = walkingCursor;
        }
        cursor = historyCursors.current[targetPage - 1];
      }
      if (cursor === undefined) throw new Error("History page cursor unavailable");
      // 一个可见页面应包含最多 10 条匹配记录，而不是固定扫描 10 条原始记录。
      const result = await loadMatchingHistoryPage(
        cursor,
        HISTORY_PAGE_SIZE,
        (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
      );
      if (historyGeneration.current !== generation) return;
      cursor = result.nextCursor;
      historyCursors.current[targetPage] = cursor;
      setHistoryLogs(result.logs);
      setHistoryNextCursor(cursor);
      setHistoryPage(targetPage);
      setHistoryLoading(false);

      if (action === "reset" && historyFiltersActive(filters)) {
        setHistoryCountLoading(true);
        const matchingRecords = await countMatchingHistoryRecords(
          (chunkCursor) => loadHistoryChunk(filters, chunkCursor, HISTORY_EXPORT_BATCH_SIZE),
        );
        if (historyGeneration.current !== generation) return;
        setHistoryTotalRecordCount(matchingRecords);
        setHistoryTotalPageCount(historyTotalPages(matchingRecords));
        setHistoryCountLoading(false);
      }
    } catch (error) {
      if (historyGeneration.current === generation) {
        void recordUiErrorDiagnosticEvent("logHistory", error);
        setHistoryError(userFacingErrorText(locale, error, "logHistory"));
      }
    } finally {
      if (historyGeneration.current === generation) {
        setHistoryLoading(false);
        setHistoryCountLoading(false);
      }
    }
  }, [historyNextCursor, historyPage, historyTotalPageCount, loadHistoryChunk, storedLogCount]);

  const loadHistoryExportPage = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    exportLocale: Locale,
  ) => {
    const requestId = allocateHistoryRequestId();
    historyGeneration.current += 1;
    setHistoryLoading(false);
    setHistoryError(null);
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(
          profile.address, requestId, cursor, deviceFilters,
          HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE,
        )
      : await loadWifiHistoryPage(
          profile.address, requestId, cursor, deviceFilters,
          HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE,
        );
    const logs = result.records
      .map(historicalLogToMachineLog)
      .map((log) => localizeCprLog(log, exportLocale))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords };
  }, [profile.address, profile.transport]);

  const refreshLogStorage = useCallback(async () => {
    const generation = ++logStorageGeneration.current;
    setLogStorageStatusOverride("loading");
    setLogStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      if (logStorageGeneration.current !== generation) return;
      setLogStorageOverride(info);
      setLogStorageStatusOverride("ready");
      return info;
    } catch (error) {
      if (logStorageGeneration.current !== generation) return;
      void recordUiErrorDiagnosticEvent("logStorage", error);
      setLogStorageError(userFacingErrorText(locale, error, "logStorage"));
      setLogStorageStatusOverride("failed");
      return null;
    }
  }, [locale, profile.address, profile.transport]);

  const refreshLogs = useCallback(async (filters: HistoryFilters) => {
    const info = await refreshLogStorage();
    await queryHistory(filters, "reset");
    if (info && !historyFiltersActive(filters)) {
      setHistoryTotalRecordCount(info.totalRecords);
      setHistoryTotalPageCount(historyTotalPages(info.totalRecords));
    }
  }, [queryHistory, refreshLogStorage]);

  useEffect(() => {
    if (activeTab !== "device") return;
    void loadBattery();
    return () => {
      batteryRequestGeneration.current += 1;
    };
  }, [activeTab, loadBattery]);
  const realtime = useMemo<RealtimeState>(() => {
    const status = state.status;
    const target = (value: number | null | undefined, unit: string, digits = 1) =>
      value == null ? undefined : t("realtime.target", { value: formatValue(value, digits), unit });
    const helper = (value: number | null | undefined) => value == null ? t("realtime.waitingData") : t("realtime.receiving");
    const metric = (id: RealtimeMetric["id"], label: string, value: number | null, unit: string, targetValue?: string): RealtimeMetric => ({
      id,
      label,
      value: formatValue(value),
      unit,
      target: targetValue,
      status: value == null ? "invalid" : "ok",
      helper: helper(value),
    });
    const runState = status?.state ?? "idle";
    const reportedMode = (() => {
      switch (status?.mode) {
        case "continuousCompression": return t("mode.continuousCompression");
        case "continuousVentilation": return t("mode.continuousVentilation");
        case "15:2": case "30:2": case "50:2": return status.mode;
        case "ccv": return "CCV";
        case "child": return t("mode.child");
        default: return "--";
      }
    })();
    const mode = shouldShowCprMode(runState) ? reportedMode : "--";
    const showComparison = shouldShowCprComparison(runState);
    const fault = runState === "fault" ? describeCprFault(status?.faultCode ?? 0, t) : null;
    return {
      runState,
      running: runState === "running",
      mode,
      runtimeSeconds: status?.runtimeSeconds ?? 0,
      headline: runState === "fault" ? t(cprAlarmLevel(status?.faultCode ?? 0) === "WARN" ? "realtime.warning" : "realtime.headlineFault") : runState === "paused" ? t("realtime.headlinePaused") : runState === "running" ? t("realtime.headlineRunning") : t("realtime.headlineIdle"),
      headlineStatus: runState === "fault" ? (cprAlarmLevel(status?.faultCode ?? 0) === "WARN" ? "warn" : "error") : runState === "paused" ? "warn" : runState === "running" ? "ok" : "idle",
      summary: runState === "fault"
        ? fault?.title ?? t("realtime.faultUnknown")
        : runState === "paused"
          ? t("realtime.pausedSummary")
          : runState === "running"
            ? status?.batteryPercent == null
              ? t("realtime.running")
              : t("realtime.runningBattery", { percent: status.batteryPercent })
            : status?.batteryPercent == null
              ? t("realtime.idle")
              : t("realtime.idleBattery", { percent: status.batteryPercent }),
      fault,
      metrics: [
        metric("depth", t("realtime.depth"), state.sample?.depthMm ?? null, "mm", showComparison ? target(state.targets?.targetDepthMm, "mm") : undefined),
        metric("rate", t("realtime.rate"), state.sample?.rateBpm ?? null, "bpm", showComparison ? target(state.targets?.targetRateBpm, "bpm") : undefined),
        metric("tidalVolume", t("realtime.tidalVolume"), state.sample?.tidalVolumeMl ?? null, "mL", showComparison ? target(state.targets?.targetTidalVolumeMl, "mL", 0) : undefined),
      ],
    };
  }, [state, t]);

  return (
    <div className="liquid-device-workspace grid gap-4 sm:gap-5">
      <header className="liquid-workspace-header liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="m-0 truncate text-2xl font-extrabold tracking-[-0.025em] text-primary sm:text-3xl">
                {profile.alias}
              </h1>
              <span className="badge badge-info badge-soft badge-sm font-bold">
                {CPR_MODEL_NAME}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <BatteryIndicator
              percent={state.status?.batteryPercent ?? null}
              chargeState={state.status?.chargeState ?? null}
            />
            <div role="tablist" className="liquid-tab-switcher grid min-w-[21rem] grid-cols-3 rounded-xl p-1">
              <button
                role="tab"
                className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${
                  activeTab === "monitor"
                    ? "liquid-tab-button-active text-primary"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                aria-selected={activeTab === "monitor"}
                onClick={() => setActiveTab("monitor")}
              >
                {t("device.monitorTab")}
              </button>
              <button
                role="tab"
                className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${
                  activeTab === "device"
                    ? "liquid-tab-button-active text-primary"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                aria-selected={activeTab === "device"}
                onClick={() => setActiveTab("device")}
              >
                {t("device.deviceTab")}
              </button>
              <button
                role="tab"
                className={`liquid-tab-button min-h-10 rounded-lg px-4 text-sm font-bold ${
                  activeTab === "logs"
                    ? "liquid-tab-button-active text-primary"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                aria-selected={activeTab === "logs"}
                onClick={() => setActiveTab("logs")}
              >
                {t("device.logsTab")}
              </button>
            </div>
            <button
              className="btn btn-ghost min-h-10 gap-2 px-3 font-bold text-error hover:bg-error/10"
              type="button"
              disabled={disconnecting}
              onClick={onDisconnect}
            >
              {disconnecting
                ? <span className="loading loading-spinner loading-sm" />
                : <AppIcon name="disconnect" className="size-5" />}
              <span>{t(disconnecting ? "device.disconnecting" : "device.disconnect")}</span>
            </button>
          </div>
        </div>
      </header>
      <div className={activeTab === "monitor" ? "" : "hidden"} aria-hidden={activeTab !== "monitor"}>
        <RealtimePage
          realtime={realtime}
          points={state.points}
          transport={profile.transport}
          etco2Mmhg={state.sample?.etco2Mmhg ?? null}
          respirationRateBpm={state.sample?.respirationRateBpm ?? null}
          spo2Percent={state.sample?.spo2Percent ?? null}
          pulseRateBpm={state.sample?.pulseRateBpm ?? null}
        />
      </div>
      {activeTab === "device" && (
        <DevicePage
          profile={profile}
          details={batteryDetails}
          loading={batteryLoading}
          error={batteryError}
          onRefresh={() => void loadBattery()}
        />
      )}
      <div className={activeTab === "logs" ? "" : "hidden"} aria-hidden={activeTab !== "logs"}>
        <LogsPage
          active={activeTab === "logs" && connectionState === "connected"}
          exportAvailable={connectionState === "connected"}
          logs={historyLogs.map((log) => localizeCprLog(log, locale))}
          exportContext={{
            deviceAlias: profile.alias,
            productNumber: profile.productNumber,
            advertisedName: profile.advertisedName,
            profileId: profile.profileId,
            transport: profile.transport,
            address: profile.address,
            firmware: profile.firmware,
            protocolVersion: profile.protocolVersion,
          }}
          storage={logStorageOverride ?? state.logStorage}
          storageStatus={logStorageStatusOverride ?? state.logStorageStatus}
          storageError={logStorageError}
          onRefreshStorage={() => void refreshLogStorage()}
          onRefreshHistory={refreshLogs}
          remoteHistory={{
            page: historyPage,
            queryingPage: historyQueryingPage,
            totalPages: historyTotalPageCount,
            totalRecords: historyTotalRecordCount,
            counting: historyCountLoading,
            hasPrevious: historyPage > 1,
            hasNext: historyNextCursor !== null,
            loading: historyLoading,
            error: historyError,
            onQuery: queryHistory,
            loadExportPage: loadHistoryExportPage,
          }}
        />
      </div>
    </div>
  );
}

export const cprDeviceModule: DeviceModule = {
  id: "tsyd-cpr-v1",
  matches: (profile) => profile.profileId === 1,
  displayName: (_profile, locale: Locale) => locale === "zh-CN" ? "心肺复苏机" : "CPR Device",
  createInitialState: () => {
    const state = initialState();
    return { state, summary: summary(state) };
  },
  reduce: reduceCprState,
  refresh: refreshCprState,
  logs: (state) => isCprState(state) ? combinedLogs(state) : [],
  alarms: (state, locale) => ({
    logs: isCprState(state) ? state.liveLogs.map((log) => localizeCprLog(log, locale)) : [],
    currentAlarm: isCprState(state)
      ? createCprCurrentAlarm(state.status?.faultCode ?? 0, state.lastSync, locale)
      : null,
  }),
  View: CprView,
};
