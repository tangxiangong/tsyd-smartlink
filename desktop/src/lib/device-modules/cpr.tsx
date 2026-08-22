import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RealtimePage from "$lib/components/RealtimePage";
import LogsPage from "$lib/components/LogsPage";
import BatteryPage from "$lib/components/BatteryPage";
import AppIcon from "$lib/components/AppIcon";
import BatteryIndicator from "$lib/components/BatteryIndicator";
import DeviceVersionInfo from "$lib/components/DeviceVersionInfo";
import { localizeCprLog } from "$lib/cpr-log-i18n";
import { useI18n } from "$lib/i18n-react";
import { buildTelemetryTrendPoint } from "$lib/telemetry";
import { describeCprFault } from "$lib/cpr-faults";
import { getBleBattery, loadBleLogStorage } from "$lib/ble-client";
import { getWifiBattery, loadWifiLogStorage } from "$lib/wifi-client";
import type { Locale } from "$lib/i18n";
import type { BatteryDetails, BleStatusEvent, LogStorageInfo, MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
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

function combinedLogs(state: CprModuleState): MachineLog[] {
  const seen = new Set<string>();
  return [...state.liveLogs, ...state.storedLogs]
    .filter((log) => {
      if (seen.has(log.id)) return false;
      seen.add(log.id);
      return true;
    })
    .slice(0, 200);
}

export function reduceCprState(value: unknown, event: DeviceEvent): DeviceModuleUpdate {
  const state = isCprState(value) ? value : initialState();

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

function CprView({
  profile,
  state: rawState,
  onDisconnect,
  disconnecting,
}: DeviceModuleViewProps) {
  const { locale, t } = useI18n();
  const [activeTab, setActiveTab] = useState<"monitor" | "battery" | "logs">("monitor");
  const [batteryDetails, setBatteryDetails] = useState<BatteryDetails | null>(null);
  const [batteryLoading, setBatteryLoading] = useState(false);
  const [batteryError, setBatteryError] = useState<string | null>(null);
  const batteryRequestGeneration = useRef(0);
  // 手动刷新的结果覆盖内核里连接时拉到的那份；两者都为空时回落到内核状态。
  const [logStorageOverride, setLogStorageOverride] = useState<LogStorageInfo | null>(null);
  const [logStorageStatusOverride, setLogStorageStatusOverride] = useState<LogStorageStatus | null>(null);
  const [logStorageError, setLogStorageError] = useState<string | null>(null);
  const logStorageGeneration = useRef(0);
  const state = isCprState(rawState) ? rawState : initialState();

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
        setBatteryError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (batteryRequestGeneration.current === generation) setBatteryLoading(false);
    }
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
    } catch (error) {
      if (logStorageGeneration.current !== generation) return;
      setLogStorageError(error instanceof Error ? error.message : String(error));
      setLogStorageStatusOverride("failed");
    }
  }, [profile.address, profile.transport]);

  useEffect(() => {
    if (activeTab !== "battery") return;
    void loadBattery();
    return () => {
      batteryRequestGeneration.current += 1;
    };
  }, [activeTab, loadBattery]);
  const localizedLiveLogs = useMemo(
    () => state.liveLogs.map((log) => localizeCprLog(log, locale)),
    [locale, state.liveLogs],
  );
  const localizedLogs = useMemo(
    () => combinedLogs(state).map((log) => localizeCprLog(log, locale)),
    [locale, state],
  );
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
      headline: runState === "fault" ? t("realtime.headlineFault") : runState === "paused" ? t("realtime.headlinePaused") : runState === "running" ? t("realtime.headlineRunning") : t("realtime.headlineIdle"),
      headlineStatus: runState === "fault" ? "error" : runState === "paused" ? "warn" : runState === "running" ? "ok" : "idle",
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
    <div className="grid gap-4 sm:gap-5">
      <header className="overflow-hidden rounded-box border border-base-300 bg-base-100 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <p className="m-0 truncate text-xs font-bold uppercase tracking-[0.14em] text-primary">{profile.alias}</p>
            </div>
            <h1 className="m-0 mt-1.5 text-2xl font-extrabold tracking-[-0.025em]">{t("device.cprWorkspace")}</h1>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <BatteryIndicator
              percent={state.status?.batteryPercent ?? null}
              chargeState={state.status?.chargeState ?? null}
            />
            <div role="tablist" className="grid min-w-[21rem] grid-cols-3 rounded-xl border border-base-300 bg-base-200 p-1">
              <button
                role="tab"
                className={`min-h-10 rounded-lg px-4 text-sm font-bold transition-colors ${
                  activeTab === "monitor"
                    ? "bg-base-100 text-primary shadow-sm"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                aria-selected={activeTab === "monitor"}
                onClick={() => setActiveTab("monitor")}
              >
                {t("device.monitorTab")}
              </button>
              <button
                role="tab"
                className={`min-h-10 rounded-lg px-4 text-sm font-bold transition-colors ${
                  activeTab === "battery"
                    ? "bg-base-100 text-primary shadow-sm"
                    : "text-base-content/55 hover:text-base-content"
                }`}
                aria-selected={activeTab === "battery"}
                onClick={() => setActiveTab("battery")}
              >
                {t("device.batteryTab")}
              </button>
              <button
                role="tab"
                className={`min-h-10 rounded-lg px-4 text-sm font-bold transition-colors ${
                  activeTab === "logs"
                    ? "bg-base-100 text-primary shadow-sm"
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
      <DeviceVersionInfo profile={profile} />
      <div className={activeTab === "monitor" ? "" : "hidden"} aria-hidden={activeTab !== "monitor"}>
        <RealtimePage
          realtime={realtime}
          points={state.points}
          recentLogs={localizedLiveLogs}
          transport={profile.transport}
          etco2Mmhg={state.sample?.etco2Mmhg ?? null}
          respirationRateBpm={state.sample?.respirationRateBpm ?? null}
          spo2Percent={state.sample?.spo2Percent ?? null}
          pulseRateBpm={state.sample?.pulseRateBpm ?? null}
        />
      </div>
      {activeTab === "battery" && (
        <BatteryPage
          details={batteryDetails}
          loading={batteryLoading}
          error={batteryError}
          onRefresh={() => void loadBattery()}
        />
      )}
      {activeTab === "logs" && (
        <LogsPage
          logs={localizedLogs}
          storage={logStorageOverride ?? state.logStorage}
          storageStatus={logStorageStatusOverride ?? state.logStorageStatus}
          storageError={logStorageError}
          onRefreshStorage={() => void refreshLogStorage()}
        />
      )}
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
  View: CprView,
};
