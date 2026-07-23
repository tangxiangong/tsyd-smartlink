import { useMemo, useState } from "react";
import RealtimePage from "$lib/components/RealtimePage";
import LogsPage from "$lib/components/LogsPage";
import AppIcon from "$lib/components/AppIcon";
import { useI18n } from "$lib/i18n-react";
import { buildTelemetryTrendPoint } from "$lib/telemetry";
import { describeCprFault } from "$lib/cpr-faults";
import type { Locale } from "$lib/i18n";
import type { MachineLog, RealtimeMetric, RealtimeState, TrendPoint } from "$lib/types";
import type { DeviceEvent, DeviceModule, DeviceModuleUpdate, DeviceModuleViewProps, DeviceSummary } from "$lib/device-kernel/types";

type CprModuleState = {
  status: Extract<DeviceEvent, { type: "status" }>["payload"] | null;
  sample: Extract<DeviceEvent, { type: "sample" }>["payload"] | null;
  targets: Extract<DeviceEvent, { type: "targets" }>["payload"] | null;
  lastRuntimeSeconds: number;
  points: TrendPoint[];
  logs: MachineLog[];
};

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
  return { status: null, sample: null, targets: null, lastRuntimeSeconds: 0, points: [], logs: [] };
}

function isCprState(value: unknown): value is CprModuleState {
  return typeof value === "object" && value !== null && "points" in value && "logs" in value;
}

function summary(state: CprModuleState, receivedAt?: Date): DeviceSummary {
  const hasStatusFault = state.status?.state === "fault";
  return {
    runState: state.status?.state ?? "unknown",
    batteryPercent: state.status?.batteryPercent ?? null,
    alarmCount: state.logs.filter((log) => log.level === "WARN" || log.level === "ERROR").length + (hasStatusFault ? 1 : 0),
    lastSync: receivedAt ? nowTime(receivedAt) : "--",
  };
}

export function reduceCprState(value: unknown, event: DeviceEvent): DeviceModuleUpdate {
  const state = isCprState(value) ? value : initialState();

  if (event.type === "status") {
    const continuingRun = state.status?.state === "running" && event.payload.state === "running";
    const next = {
      ...state,
      status: event.payload,
      sample: continuingRun ? state.sample : null,
      lastRuntimeSeconds:
        event.payload.runtimeSeconds > 0 || event.payload.state !== "idle"
          ? event.payload.runtimeSeconds
          : state.lastRuntimeSeconds,
    };
    return { state: next, summary: summary(next, event.receivedAt) };
  }

  if (event.type === "targets") {
    const next = { ...state, targets: event.payload };
    return { state: next, summary: summary(next, event.receivedAt) };
  }

  if (event.type === "sample") {
    if (state.status?.state !== "running") {
      return { state, summary: summary(state, event.receivedAt) };
    }
    const hasActualReading = [event.payload.depthMm, event.payload.rateBpm, event.payload.tidalVolumeMl, event.payload.etco2Mmhg]
      .some((value) => value != null && Number.isFinite(value));
    const next = {
      ...state,
      sample: event.payload,
      points: hasActualReading ? [
        ...state.points.slice(-59),
        buildTelemetryTrendPoint({
          minute: formatChartTime(event.receivedAt),
          sample: event.payload,
          targets: state.targets,
          previous: state.points[state.points.length - 1],
        }),
      ] : state.points,
    };
    return { state: next, summary: summary(next, event.receivedAt) };
  }

  if (event.type === "history") {
    const existingIds = new Set(state.logs.map((log) => log.id));
    const next = {
      ...state,
      logs: [
        ...state.logs,
        ...event.payload.filter((log) => !existingIds.has(log.id)),
      ].slice(0, 200),
    };
    return { state: next, summary: summary(next, event.receivedAt) };
  }

  const log = event.payload;
  const next = {
    ...state,
    logs: [
      {
        id: `device-log-${event.receivedAt.getTime()}-${log.code}-${log.arg0}-${log.arg1}`,
        date: formatDate(event.receivedAt),
        time: formatTime(event.receivedAt),
        level: log.level,
        module: log.module,
        event: log.eventName,
        summary: log.summary,
        rawText: `${formatTime(event.receivedAt)} ${log.module} ${log.eventName} ${log.summary} code=0x${log.code.toString(16).toUpperCase().padStart(4, "0")}`,
        integrity: "需复核" as const,
      },
      ...state.logs,
    ].slice(0, 200),
  };
  return { state: next, summary: summary(next, event.receivedAt) };
}

function formatValue(value: number | null, fractionDigits = 1) {
  if (value === null || Number.isNaN(value)) return "--";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(fractionDigits).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function CprView({ profile, state: rawState }: DeviceModuleViewProps) {
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<"monitor" | "logs">("monitor");
  const [showInfo, setShowInfo] = useState(false);
  const state = isCprState(rawState) ? rawState : initialState();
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
    const mode = (() => {
      switch (status?.mode) {
        case "continuousCompression": return t("mode.continuousCompression");
        case "continuousVentilation": return t("mode.continuousVentilation");
        case "15:2": case "30:2": case "50:2": return status.mode;
        case "ccv": return "CCV";
        case "child": return t("mode.child");
        default: return t("mode.idle");
      }
    })();
    const runState = status?.state ?? "idle";
    const fault = runState === "fault" ? describeCprFault(status?.faultCode ?? 0, t) : null;
    return {
      running: runState === "running",
      mode,
      runtimeSeconds: status?.runtimeSeconds ?? 0,
      lastRuntimeSeconds: state.lastRuntimeSeconds,
      headline: runState === "fault" ? t("realtime.headlineFault") : runState === "paused" ? t("realtime.headlinePaused") : runState === "running" ? t("realtime.headlineRunning") : t("realtime.headlineIdle"),
      headlineStatus: runState === "fault" ? "error" : runState === "paused" ? "warn" : runState === "running" ? "ok" : "idle",
      summary: runState === "fault" ? t("realtime.faultCode", { code: (status?.faultCode ?? 0).toString(16).toUpperCase().padStart(4, "0") }) : t("realtime.waitingBluetooth"),
      fault,
      metrics: [
        metric("depth", t("realtime.depth"), state.sample?.depthMm ?? null, "mm", target(state.targets?.targetDepthMm, "mm")),
        metric("rate", t("realtime.rate"), state.sample?.rateBpm ?? null, "bpm", target(state.targets?.targetRateBpm, "bpm")),
        metric("tidalVolume", t("realtime.tidalVolume"), state.sample?.tidalVolumeMl ?? null, "mL", target(state.targets?.targetTidalVolumeMl, "mL", 0)),
        metric("etco2", "EtCO₂", state.sample?.etco2Mmhg ?? null, "mmHg"),
      ],
    };
  }, [state, t]);

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-base-300 pb-3">
        <div>
          <p className="m-0 text-xs font-bold uppercase tracking-[0.16em] text-primary">{profile.alias}</p>
          <h1 className="m-0 mt-1 text-2xl font-extrabold">{t("device.cprWorkspace")}</h1>
        </div>
        <div className="flex items-center gap-3">
          <div role="tablist" className="tabs tabs-box p-1">
            <button role="tab" className={`tab min-h-10 px-4 font-semibold ${activeTab === "monitor" ? "tab-active" : ""}`} aria-selected={activeTab === "monitor"} onClick={() => setActiveTab("monitor")}>{t("device.monitorTab")}</button>
            <button role="tab" className={`tab min-h-10 px-4 font-semibold ${activeTab === "logs" ? "tab-active" : ""}`} aria-selected={activeTab === "logs"} onClick={() => setActiveTab("logs")}>{t("device.logsTab")}</button>
          </div>
          <button className="btn btn-ghost btn-sm btn-square" type="button" aria-label={t("device.info")} onClick={() => setShowInfo(true)}>
            <AppIcon name="info" className="size-5" />
          </button>
        </div>
      </header>
      {activeTab === "monitor" ? <RealtimePage realtime={realtime} points={state.points} recentLogs={state.logs} /> : <LogsPage logs={state.logs} />}

      {showInfo && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-md">
            <div className="flex items-center justify-between gap-3">
              <h2 className="m-0 text-lg font-extrabold">{t("device.info")}</h2>
              <button className="btn btn-ghost btn-sm btn-square" type="button" aria-label={t("connection.close")} onClick={() => setShowInfo(false)}><AppIcon name="close" className="size-5" /></button>
            </div>
            <dl className="m-0 mt-4 grid gap-2">
              {[
                [t("device.model"), t("device.cprWorkspace")],
                [t("device.connection"), profile.transport === "wifi" ? "WiFi" : t("status.bluetooth")],
                [t("device.address"), profile.address],
                [t("device.firmware"), profile.firmware],
              ].map(([label, value]) => (
                <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] items-center gap-3 border-b border-base-200 py-2 last:border-0">
                  <dt className="text-xs font-bold text-base-content/45">{label}</dt>
                  <dd className="m-0 truncate text-sm font-bold tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
          <button className="modal-backdrop cursor-default" type="button" aria-label={t("connection.close")} onClick={() => setShowInfo(false)} />
        </dialog>
      )}
    </div>
  );
}

export const cprDeviceModule: DeviceModule = {
  id: "tsyd-cpr-v1",
  matches: (profile) => profile.modelId === 0x01,
  displayName: (_profile, locale: Locale) => locale === "zh-CN" ? "心肺复苏机" : "CPR Device",
  createInitialState: () => {
    const state = initialState();
    return { state, summary: summary(state) };
  },
  reduce: reduceCprState,
  logs: (state) => isCprState(state) ? state.logs : [],
  View: CprView,
};
