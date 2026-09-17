import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import {
  selectActiveAlarms,
  type AlarmEntry,
} from "../src/lib/components/alarm-aggregation";
import {
  INFUSION_MODES,
  INFUSION_SPECIAL_STATE_MOCKS,
  calculateInfusionRemainingSeconds,
  calculateMockAccumulatedVolume,
  calculateInfusionVisualization,
  calculateProgramPresetVolume,
  createInfusionCurrentAlarm,
  createInfusionPumpModuleState,
  formatInfusionCountdown,
  infusionVisibleParameterIds,
  parseInfusionDuration,
  reduceInfusionPumpState,
  resolveInfusionRemainingTime,
} from "../src/lib/device-modules/infusion-pump";
import { AlarmLifecycle } from "../src/lib/types";

function alarmEntry(key: string, profileId: number, sourceId: string, code: number, lifecycle: AlarmLifecycle): AlarmEntry {
  return {
    key,
    profileId,
    sourceId,
    deviceName: sourceId,
    lifecycle,
    alarm: {
      id: key,
      date: "2026-09-02",
      time: "12:00:00",
      level: "ERROR",
      module: "输液泵",
      event: `报警 ${code}`,
      summary: `报警 ${code}`,
      integrity: "需复核",
      source: "realtime",
      alarmLifecycle: lifecycle,
      deviceEvent: { code, arg0: 0, arg1: 0 },
    },
  };
}

describe("realtime alarm aggregation", () => {
  test("deduplicates by device and code with active alarms taking priority", () => {
    const current = alarmEntry("current", 2, "pump-a", 0x0211, AlarmLifecycle.Active);
    const sameEvent = alarmEntry("same-event", 2, "pump-a", 0x0211, AlarmLifecycle.Transient);
    const otherProfile = alarmEntry("other-profile", 1, "pump-a", 0x0211, AlarmLifecycle.Transient);
    const otherDevice = alarmEntry("other-device", 2, "pump-b", 0x0211, AlarmLifecycle.Transient);
    const otherCode = alarmEntry("other-code", 2, "pump-a", 0x020c, AlarmLifecycle.Transient);

    const selection = selectActiveAlarms(
      [current],
      [sameEvent, otherProfile, otherDevice, otherCode],
      5,
    );

    expect(selection.activeAlarms.map((entry) => entry.key)).toEqual([
      "current",
      "other-profile",
      "other-device",
      "other-code",
    ]);
    expect(selection.activeAlarms[0]?.lifecycle).toBe(AlarmLifecycle.Active);
    expect(selection.shadowedEventKeys).toEqual(["same-event"]);
  });

  test("removes a shadowed transient event before an active alarm is reset", () => {
    const current = alarmEntry("current", 2, "pump-a", 0x0211, AlarmLifecycle.Active);
    const sameEvent = alarmEntry("same-event", 2, "pump-a", 0x0211, AlarmLifecycle.Transient);
    const selection = selectActiveAlarms([current], [sameEvent]);
    const remainingEvents = [sameEvent].filter(
      (entry) => !selection.shadowedEventKeys.includes(entry.key),
    );

    expect(selectActiveAlarms([], remainingEvents).activeAlarms).toEqual([]);
  });
});

describe("infusion mode parameters", () => {
  test("contains all eight modes from the UI specification", () => {
    expect(INFUSION_MODES).toEqual([
      "dropRate",
      "volume",
      "weight",
      "drugLibrary",
      "program",
      "timeVolume",
      "neonatal",
      "micro",
    ]);
  });

  test("hides only drop rate in weight, drug, and program modes", () => {
    for (const mode of ["weight", "drugLibrary", "program"] as const) {
      const ids = infusionVisibleParameterIds(mode);
      expect(ids).not.toContain("dropRate");
      expect(ids).toContain("remainingTime");
    }
  });

  test("shows remaining time with time-volume parameters", () => {
    const ids = infusionVisibleParameterIds("timeVolume");
    expect(ids).toContain("dropRate");
    expect(ids).toContain("remainingTime");
    expect(ids).toContain("totalInfusionTime");
    expect(ids).toContain("infusedTime");
  });

  test("adds each mode-specific parameter group", () => {
    expect(infusionVisibleParameterIds("weight")).toEqual(expect.arrayContaining([
      "drugConcentration", "doseRate", "weight",
    ]));
    expect(infusionVisibleParameterIds("drugLibrary")).toEqual(expect.arrayContaining([
      "drugConcentration", "doseRate", "drug", "weight",
    ]));
    expect(infusionVisibleParameterIds("program")).toContain("stageDelay");
    expect(infusionVisibleParameterIds("program")).not.toContain("configuredStages");
    expect(infusionVisibleParameterIds("program")).not.toContain("currentStage");
  });
});

describe("infusion visualization", () => {
  test("derives animation timing and volume progress from the displayed values", () => {
    const metrics = calculateInfusionVisualization({
      flowRateMlPerHour: 60,
      dropFactorDropsPerMl: 20,
      presetVolumeMl: 500,
      accumulatedVolumeMl: 36.8,
    });

    expect(metrics).toMatchObject({
      dropsPerMinute: 20,
      dropIntervalSeconds: 3,
      remainingVolumeMl: 463.2,
    });
    expect(metrics.completionPercentage).toBeCloseTo(7.36, 8);
  });

  test("clamps accumulated volume to the configured total", () => {
    expect(calculateInfusionVisualization({
      flowRateMlPerHour: 0,
      dropFactorDropsPerMl: 20,
      presetVolumeMl: 100,
      accumulatedVolumeMl: 120,
    })).toMatchObject({
      dropsPerMinute: 0,
      dropIntervalSeconds: 0,
      completionPercentage: 100,
      remainingVolumeMl: 0,
    });
  });

  test("parses and formats the protocol-ready remaining-time countdown", () => {
    expect(parseInfusionDuration("07:42:18")).toBe(27_738);
    expect(formatInfusionCountdown(27_737)).toBe("07:42:17");
    expect(formatInfusionCountdown(-1)).toBe("00:00:00");
    expect(parseInfusionDuration("07:72:18")).toBeNull();
  });

  test("calculates a countdown when the protocol does not provide one", () => {
    const telemetry = {
      remainingTime: "",
      flowRateMlPerHour: 60,
      presetVolumeMl: 500,
      accumulatedVolumeMl: 50,
    };

    expect(calculateInfusionRemainingSeconds(telemetry)).toBe(27_000);
    expect(resolveInfusionRemainingTime(telemetry)).toBe("07:30:00");
    expect(resolveInfusionRemainingTime({ ...telemetry, flowRateMlPerHour: 0 })).toBe("--:--:--");
  });

  test("calculates the programming preset from every stage", () => {
    expect(calculateProgramPresetVolume([
      { id: 1, volume: "50 mL", time: "00:30:00", flowRate: "100 mL/h" },
      { id: 2, volume: "60 mL", time: "01:00:00", flowRate: "60 mL/h" },
      { id: 3, volume: "invalid", time: "00:00:00", flowRate: "0 mL/h" },
    ])).toBe(110);
  });

  test("gives every special condition independent values and animation timing", () => {
    expect(Object.keys(INFUSION_SPECIAL_STATE_MOCKS)).toEqual(["kvo", "bolus", "prime"]);
    expect(new Set(Object.values(INFUSION_SPECIAL_STATE_MOCKS).map(
      (parameters) => parameters.flowRateMlPerHour,
    )).size).toBe(3);
    expect(new Set(Object.values(INFUSION_SPECIAL_STATE_MOCKS).map(
      (parameters) => parameters.presetVolumeMl,
    )).size).toBe(3);

    const dropPeriods = Object.values(INFUSION_SPECIAL_STATE_MOCKS).map((parameters) =>
      calculateInfusionVisualization({ ...parameters, dropFactorDropsPerMl: 20 }).dropIntervalSeconds
    );
    expect(new Set(dropPeriods).size).toBe(3);
    for (const parameters of Object.values(INFUSION_SPECIAL_STATE_MOCKS)) {
      expect(resolveInfusionRemainingTime(parameters)).not.toBe("--:--:--");
    }
  });

  test("advances local mock volume at the configured physical flow rate", () => {
    expect(calculateMockAccumulatedVolume({
      flowRateMlPerHour: 60,
      presetVolumeMl: 500,
      accumulatedVolumeMl: 36.8,
    }, 60)).toBeCloseTo(37.8, 8);
    expect(calculateMockAccumulatedVolume({
      flowRateMlPerHour: 60,
      presetVolumeMl: 37,
      accumulatedVolumeMl: 36.8,
    }, 60)).toBe(37);
  });

  test("provides eight mock programming stages", () => {
    const state = createInfusionPumpModuleState().state as {
      telemetry: {
        currentStage: number;
        flowRateMlPerHour: number;
        programStages: Array<{ id: number; flowRate: string }>;
      };
    };

    expect(state.telemetry.programStages).toHaveLength(8);
    const currentStage = state.telemetry.programStages.find(
      (stage) => stage.id === state.telemetry.currentStage,
    );
    expect(currentStage?.flowRate).toBe(`${state.telemetry.flowRateMlPerHour} mL/h`);
  });
});

describe("infusion profile state ownership", () => {
  const receivedAt = new Date("2026-08-31T12:34:56Z");
  const status = {
    sessionId: "wifi:pump",
    state: "idle" as const,
    mode: "unknown" as const,
    runtimeSeconds: 42,
    batteryPercent: 27,
    faultCode: 12,
    chargeState: "charging" as const,
  };

  test("uses bootstrap STATUS before any profile sample", () => {
    const initial = createInfusionPumpModuleState();
    const result = reduceInfusionPumpState(initial.state, {
      type: "status",
      payload: status,
      receivedAt,
    });
    const state = result.state as any;
    expect(state.telemetry).toMatchObject({
      runState: "idle",
      runtimeSeconds: 42,
      batteryPercent: 27,
      faultCode: 12,
      chargeState: "charging",
      pressureKpa: null,
      heaterSetTemperatureC: null,
      heaterCurrentTemperatureC: null,
      drugConcentrationMgPerMl: null,
      doseRateMicrogramsPerKgMinute: null,
      weightKg: null,
    });
    expect(result.summary).toMatchObject({ runState: "idle", batteryPercent: 27, alarmCount: 1 });
  });

  test("derives the current readable alarm from STATUS and counts only active state", () => {
    const current = createInfusionCurrentAlarm(15, "20:01:02", receivedAt);
    expect(current).toMatchObject({
      id: "infusion-current-alarm-15",
      level: "ERROR",
      event: "下气泡传感器故障",
      summary: "当前设备报警：下气泡传感器故障",
      alarmLifecycle: AlarmLifecycle.Active,
      deviceEvent: { code: 0x020F },
    });

    const initial = createInfusionPumpModuleState();
    const faulted = reduceInfusionPumpState(initial.state, {
      type: "status",
      payload: { ...status, faultCode: 15 },
      receivedAt,
    });
    const logged = reduceInfusionPumpState(faulted.state, {
      type: "log",
      payload: {
        sessionId: status.sessionId,
        level: "ERROR",
        module: "输液泵",
        eventName: "下气泡传感器故障",
        code: 0x020F,
        arg0: 0,
        arg1: 0,
        summary: "设备报警：下气泡传感器故障",
        alarmLifecycle: AlarmLifecycle.Transient,
      },
      receivedAt,
    });
    expect(logged.summary.alarmCount).toBe(1);

    const repeated = reduceInfusionPumpState(logged.state, {
      type: "log",
      payload: {
        sessionId: status.sessionId,
        level: "ERROR",
        module: "输液泵",
        eventName: "下气泡传感器故障",
        code: 0x020F,
        arg0: 0,
        arg1: 0,
        summary: "设备报警：下气泡传感器故障",
        alarmLifecycle: AlarmLifecycle.Transient,
      },
      receivedAt: new Date(receivedAt.getTime() + 10_000),
    });
    expect((repeated.state as any).logs).toHaveLength(2);
    expect((repeated.state as any).logs[0].id).not.toBe((repeated.state as any).logs[1].id);

    const cleared = reduceInfusionPumpState(repeated.state, {
      type: "status",
      payload: { ...status, state: "idle", faultCode: 0 },
      receivedAt,
    });
    expect(cleared.summary.alarmCount).toBe(0);
    expect((cleared.state as any).logs).toHaveLength(2);
  });

  test("keeps long-no-operation persistent from live samples until the device clears it", () => {
    const initial = createInfusionPumpModuleState();
    const connected = reduceInfusionPumpState(initial.state, {
      type: "status",
      payload: { ...status, state: "idle", faultCode: 0 },
      receivedAt,
    });
    const active = reduceInfusionPumpState(connected.state, {
      type: "infusion",
      payload: { generation: 1, runState: "idle", faultCode: 20 },
      receivedAt: new Date(receivedAt.getTime() + 1_000),
    });
    expect(active.summary.alarmCount).toBe(1);
    expect(active.summary.runState).toBe("idle");
    expect(createInfusionCurrentAlarm(
      (active.state as any).telemetry.faultCode,
      (active.state as any).lastSync,
      receivedAt,
    )).toMatchObject({
      id: "infusion-current-alarm-20",
      event: "长时间未操作",
      summary: "当前设备报警：长时间未操作",
    });

    const cleared = reduceInfusionPumpState(active.state, {
      type: "infusion",
      payload: { generation: 2, runState: "idle", faultCode: 0 },
      receivedAt: new Date(receivedAt.getTime() + 2_000),
    });
    expect(cleared.summary.alarmCount).toBe(0);
    expect(createInfusionCurrentAlarm(
      (cleared.state as any).telemetry.faultCode,
      (cleared.state as any).lastSync,
      receivedAt,
    )).toBeNull();
  });

  test("keeps unknown device values empty and never substitutes English demo data", () => {
    const source = readFileSync("src/lib/device-modules/infusion-pump.tsx", "utf8");
    const localizedParameter = source.slice(
      source.indexOf("function localizedParameter"),
      source.indexOf("function initialLogs"),
    );
    expect(localizedParameter).not.toContain("Dopamine");
    expect(localizedParameter).not.toContain("TSYD 20 drops/mL");
    expect(localizedParameter).toContain('unit: "drops/mL"');
  });

  test("STATUS and sample arrival order preserve both status and live values", () => {
    const initial = createInfusionPumpModuleState();
    const sampled = reduceInfusionPumpState(initial.state, {
      type: "infusion",
      payload: { generation: 1, flowRateMlPerHour: 66 },
      receivedAt,
    });
    const statusAfterSample = reduceInfusionPumpState(sampled.state, {
      type: "status",
      payload: status,
      receivedAt,
    });
    expect((statusAfterSample.state as any).telemetry).toMatchObject({
      flowRateMlPerHour: 66,
      runtimeSeconds: 42,
      faultCode: 12,
    });

    const statusFirst = reduceInfusionPumpState(initial.state, {
      type: "status",
      payload: status,
      receivedAt,
    });
    const sampleAfterStatus = reduceInfusionPumpState(statusFirst.state, {
      type: "infusion",
      payload: { generation: 1, flowRateMlPerHour: 77 },
      receivedAt,
    });
    expect((sampleAfterStatus.state as any).telemetry).toMatchObject({
      flowRateMlPerHour: 77,
      runtimeSeconds: 42,
      batteryPercent: 27,
      faultCode: 12,
    });
  });

  test("generation changes clear configuration only and use declared stage count", () => {
    const initial = createInfusionPumpModuleState();
    let result = reduceInfusionPumpState(initial.state, { type: "status", payload: status, receivedAt });
    result = reduceInfusionPumpState(result.state, {
      type: "infusion",
      payload: {
        generation: 1,
        flowRateMlPerHour: 88,
        configuredStages: 8,
        currentStage: 2,
        textChunk: { kind: "drug", total: 1, offset: 0, bytes: [65] },
        programStage: { index: 2, configured: true, durationSeconds: 60, volumeMl: 10, flowRateMlPerHour: 20 },
      },
      receivedAt,
    });
    expect((result.state as any).telemetry).toMatchObject({ configuredStages: 8, currentStage: 3, drug: "A" });
    result = reduceInfusionPumpState(result.state, {
      type: "infusion",
      payload: { generation: 2, mode: "program" },
      receivedAt,
    });
    expect((result.state as any).telemetry).toMatchObject({
      flowRateMlPerHour: 88,
      runtimeSeconds: 42,
      batteryPercent: 27,
      faultCode: 12,
      chargeState: "charging",
      configuredStages: 0,
      currentStage: 0,
      drug: "",
      programStages: [],
    });
  });
});

describe("infusion-pump UI boundaries", () => {
  const infusion = readFileSync("src/lib/device-modules/infusion-pump.tsx", "utf8");
  const styles = readFileSync("src/app.css", "utf8");
  const header = readFileSync("src/lib/components/DeviceWorkspaceHeader.tsx", "utf8");
  const history = readFileSync("src/lib/components/DeviceHistoryView.tsx", "utf8");
  const cpr = readFileSync("src/lib/device-modules/cpr.tsx", "utf8");
  const realtime = readFileSync("src/lib/components/RealtimePage.tsx", "utf8");
  const alarms = readFileSync("src/lib/components/RealtimeAlarmCenter.tsx", "utf8");
  const logs = readFileSync("src/lib/components/LogsPage.tsx", "utf8");
  const app = readFileSync("src/App.tsx", "utf8");
  const i18n = readFileSync("src/lib/i18n.ts", "utf8");

  test("renders the shared battery indicator from STATUS without requesting CPR battery details", () => {
    expect(header).toContain("<BatteryIndicator");
    expect(infusion).toContain("batteryPercent={telemetry.batteryPercent}");
    expect(infusion).toContain("chargeState={telemetry.chargeState}");
    expect(infusion).not.toContain("getBleBattery");
    expect(infusion).not.toContain("getWifiBattery");
  });

  test("uses the same remote storage, cursor pagination and resumable export surface as CPR", () => {
    expect(history).toContain("loadBleHistoryPage");
    expect(history).toContain("loadWifiHistoryPage");
    expect(history).toContain("remoteHistory={isLocalSession ? undefined");
    expect(history).toContain("loadHistoryExportPage");
    expect(history).toContain("onRefreshHistory={isLocalSession ? undefined : refreshLogs}");
    expect(infusion).not.toContain("const info = await refreshLogStorage();");
    expect(logs).not.toContain("autoResumeExport");
    expect(logs).not.toContain("autoResumeCheckpointRef");
    expect(logs).not.toContain("previousExportAvailableRef");
    expect(logs).not.toContain("const reconnected =");
    expect(i18n).toContain('"logs.exportInterrupted": "连接已中断，请重新连接后手动继续"');
    expect(logs).toContain("showStorage = true");
    expect(logs).toContain("showFilters = true");
    expect(logs).toContain("<LogRefreshButton");
    expect(logs).toContain("onRefreshHistory(historyFilters)");
    expect(history).toContain("totalRecords: historyTotalRecordCount");
    expect(logs).toContain("profileId={exportContext?.profileId ?? undefined}");
    expect(logs).not.toContain("clearFilters();\n                void onRefreshHistory");
    expect(cpr).toContain("<DeviceHistoryView");
    expect(infusion).toContain("<DeviceHistoryView");
    expect(history).toContain('if (!active || isLocalSession');
    const storageBar = readFileSync("src/lib/components/LogStorageBar.tsx", "utf8");
    const refreshButton = readFileSync("src/lib/components/LogRefreshButton.tsx", "utf8");
    expect(storageBar).toContain("<LogRefreshButton");
    expect(refreshButton).toContain('className={`${buttonBase} btn-ghost shrink-0`}');
    expect(refreshButton).toContain('<AppIcon name="refresh" className="size-4" />');
    expect(refreshButton).toContain('t("logs.storageRefresh")');
    expect(storageBar).toContain("USAGE_WATERMARK_RATIO");
    expect(storageBar).toContain("storage-bar-composition");
    expect(storageBar).toContain('t("logs.storageUsed"');
    expect(storageBar).toContain('t("logs.storageFreeTip"');
    expect(storageBar).toContain('["输液操作", "输液报警"]');
  });

  test("keeps successful per-record protocol traffic out of persistent diagnostics", () => {
    const ble = readFileSync("src-tauri/src/desktop_ble.rs", "utf8");
    const wifi = readFileSync("src-tauri/src/desktop_wifi.rs", "utf8");
    expect(ble).not.toContain('"telemetry.ble.protocol.request"');
    expect(ble).not.toContain('"telemetry.ble.protocol.response"');
    expect(ble).not.toContain('"candidate"');
    expect(ble).toContain('"telemetry.ble.protocol.timeout"');
    expect(wifi).not.toContain('"telemetry.wifi.protocol.request"');
    expect(wifi).not.toContain('"telemetry.wifi.protocol.response"');
    expect(wifi).not.toContain('"candidate"');
    expect(wifi).toContain('"telemetry.wifi.protocol.response_error"');
  });

  test("shares the exact realtime alarm center with the CPR workspace", () => {
    expect(infusion).not.toContain("RealtimeAlarmCenter");
    expect(realtime).not.toContain("RealtimeAlarmCenter");
    expect(app).toContain("<RealtimeAlarmCenter");
    expect(app).toContain("sources={alarmSources}");
    expect(app).toContain("deviceName: session.profile.alias");
    expect(app).toContain("profileId: session.profile.profileId");
    const overview = readFileSync("src/lib/components/OverviewPage.tsx", "utf8");
    expect(app).toContain('activePage !== "overview" && <RealtimeAlarmCenter');
    expect(overview).toContain('sources={props.alarmSources} showDeviceName notificationPlacement="before-actions"');
    expect(overview).toContain("online.filter((session) => session.summary.alarmCount > 0).length");
    expect(alarms).toContain("sources, showDeviceName = false");
    expect(alarms).toContain("alarm.alarmLifecycle === AlarmLifecycle.Active");
    expect(alarms).toContain("alarm.alarmLifecycle === AlarmLifecycle.Transient");
    expect(alarms).toContain("entry.lifecycle === AlarmLifecycle.Transient");
    expect(alarms).not.toContain("persistent");
    expect(alarms).toContain("selectActiveAlarms(");
    expect(alarms).toContain("shadowedEventKeySignature");
    expect(alarms).not.toContain("currentAlarmKeys");
    expect(alarms).not.toContain("alarm.deviceEvent?.code !== currentCode");
    expect(alarms).not.toContain("同码 LOG_EVENT 仍作为每周期一次的临时提醒叠放");
    expect(alarms).toContain("3_000");
    expect(alarms).toContain("clearAllAlarms");
    expect(alarms).toContain("clearAlarm");
    expect(alarms).toContain("break-words text-sm font-semibold");
    expect(i18n).toContain('"overview.alarms": "报警设备"');
    expect(i18n).toContain('"overview.alarms": "Devices with alarms"');
  });

  test("uses only a pressure level bar and does not render trend charts", () => {
    expect(infusion).toContain("function PressureIndicator");
    expect(infusion).toContain("pressure-level-band");
    expect(infusion).toContain("pressure-level-labels");
    expect(infusion).toContain('"--pressure-position"');
    expect(infusion).toContain('pressureLevel === "low" ? "is-active"');
    expect(styles).toContain(".pressure-display");
    expect(styles).toContain("background: #ef625c;");
    expect(infusion).not.toContain("pressure-gauge");
    expect(styles).not.toContain(".pressure-gauge");
    expect(styles).not.toContain(".infusion-pressure-readout > span");
    expect(infusion).not.toContain("pressure-gauge-reading");
    expect(infusion).not.toContain('t("infusion.pressureStable")');
    expect(styles).not.toContain(".pressure-gauge-reading");
    expect(infusion).not.toContain("MetricChart");
    expect(infusion).not.toContain("infusion.trends");
  });

  test("implements the infusion pump as a reusable device module", () => {
    expect(infusion).toContain('id: "tsyd-infusion-pump"');
    expect(infusion).toContain("type InfusionPumpTelemetry");
    expect(infusion).toContain("state: rawState");
  });

  test("integrates every parameter into one card-free infusion panel", () => {
    expect(infusion).toContain('className="infusion-animation-card"');
    expect(infusion).toContain('className="infusion-detail-grid"');
    expect(infusion).toContain("INFUSION_ANIMATION_PARAMETER_IDS.has(definition.id)");
    expect(infusion).toContain("MERGED_TEMPERATURE_PARAMETER_IDS.has(definition.id)");
    expect(infusion).toContain("function InlineParameter");
    expect(infusion).toContain("function TemperatureReadout");
    expect(infusion).toContain('<TemperatureReadout telemetry={telemetry} showData={!isStandby} />');
    expect(infusion).toContain('className="infusion-temperature-icon"');
    expect(infusion).toContain('className="infusion-live-side is-left"');
    expect(infusion).toContain('className="infusion-live-side is-right"');
    expect(infusion).toContain('className="infusion-set-brand"');
    expect(styles).toContain(".infusion-temperature-readings");
    expect(styles).toContain(".infusion-temperature-icon");
    expect(styles).toContain('"left animation right"');
    expect(styles).toContain(".infusion-detail-item");
    expect(infusion).not.toContain("function ParameterCard");
    expect(infusion).not.toContain("function TemperatureCard");
    expect(infusion).not.toContain('className="infusion-parameter-card-grid"');
    expect(styles).not.toContain(".infusion-parameter-card-grid");
    expect(styles).not.toContain(".pressure-gauge-card");
    expect(styles).not.toContain(".infusion-temperature-card");
    expect(infusion).toContain('className="infusion-live-readout is-flow-rate"');
    expect(infusion).toContain('className="infusion-live-readout is-drop-rate"');
    expect(infusion).toContain('className="infusion-volume-readouts"');
    expect(infusion).toContain('className="infusion-countdown"');
    expect(infusion).toContain('"remainingTime",');
    expect(infusion).toContain("useInfusionCountdown");
    expect(infusion).toContain("1_000");
    expect(infusion).toContain("calculateMockAccumulatedVolume");
    expect(infusion).toContain("mockAccumulatedVolume");
    expect(infusion).toContain("setMockAccumulatedVolume");
    expect(infusion).toContain("programStages: MOCK_INFUSION_TELEMETRY.programStages");
    expect(infusion).toContain("currentStage: MOCK_INFUSION_TELEMETRY.currentStage");
    expect(infusion).toContain("performance.now()");
    expect(infusion).toContain('className="infusion-bottle-tube"');
    expect(infusion).toContain('transform="translate(-45 0)"');
    expect(infusion).toContain('className="infusion-bottle-connector"');
    expect(infusion).toContain("M95 144 C126 164 151 142 142 116 S151 65 176 67 S197 44 220 36");
    expect(infusion).toContain('className="infusion-drip-chamber-liquid"');
    expect(infusion).not.toContain('className="infusion-bottle-remaining"');
    expect(styles).toContain(".infusion-live-stage");
    expect(styles).toContain("row-gap: 0.75rem;");
    expect(styles).not.toContain("margin-bottom: -0.45rem;");
    expect(styles).not.toContain("grid-template-columns: minmax(0, 1fr) minmax(20rem, 1fr)");
    expect(styles).toContain("width: min(100%, 56rem);");
    expect(styles).not.toContain("infusion-pump-head");
    expect(styles).not.toContain("infusion-pump-rotor");
  });

  test("keeps the temporary mode switch floating outside the formal layout", () => {
    expect(infusion).toContain('<details className="infusion-mode-debug-control">');
    expect(infusion).toContain("statusBadge(runStateBadgeTones[telemetry.runState])");
    expect(infusion).toContain('t("infusion.runStateSelector")');
    expect(infusion).toContain('<option value="idle">');
    expect(infusion).toContain('<option value="paused">');
    expect(infusion).toContain("manualRunState");
    expect(infusion).toContain("function changeManualSpecialState");
    expect(infusion).toContain("INFUSION_SPECIAL_STATE_MOCKS[manualSpecialState]");
    expect(infusion).toContain("onSpecialStateChange={changeManualSpecialState}");
    expect(infusion).toContain('manualRunState !== "running"');
    expect(infusion).toContain("function changeManualRunState");
    expect(infusion).toContain("onRunStateChange={changeManualRunState}");
    expect(infusion).toContain('key={telemetry.runState === "idle" ? "idle" : "active"}');
    expect(infusion).toContain('const isStandby = telemetry.runState === "idle"');
    expect(infusion).toContain('telemetry.runState !== "idle"');
    expect(infusion).toContain('!(activeSpecialState && telemetry.runState === "running")');
    expect(infusion).not.toContain("infusion-run-state");
    expect(infusion).toContain("!isStandby && showRemainingTime");
    expect(infusion).toContain('mode === "drugLibrary"');
    expect(infusion).toContain('definition.id === "drug"');
    expect(infusion).toContain('className="infusion-bottle-drug"');
    expect(infusion).toContain("!isStandby && detailParameters.length > 0");
    expect(infusion).toContain("detailParameters.map");
    expect(styles).toContain(".infusion-bottle-drug");
    expect(styles).toContain("justify-self: center;");
    expect(styles).not.toContain("margin-left: 30%;");
    expect(infusion).toContain('showData={!isStandby}');
    expect(infusion).toContain('isStandby\n              ? "--"');
    expect(infusion).toContain('{showData && value !== null && max > 0 ? (');
    expect(infusion).toContain(') : <strong>--</strong>}');
    expect(infusion).not.toContain('{showData && <i style={{ "--pressure-position"');
    expect(infusion).toContain('{!isStandby && <circle className="infusion-chamber-drop"');
    expect(styles).toContain("grid-template-columns: 11rem minmax(16rem, 18rem) 11rem;");
    expect(styles).toContain("grid-template-rows: 2.75rem 1.2rem 10rem;");
    expect(styles).toContain("grid-template-rows: 2.75rem 1.2rem 10rem minmax(7rem, auto);");
    expect(styles).toContain("grid-template-columns: 5.25rem;");
    expect(styles).toContain("width: 5.25rem;");
    expect(styles).not.toContain(".infusion-run-state");
    expect(styles).not.toContain(".infusion-live-stage.is-standby");
    expect(styles).toContain("position: fixed");
    expect(styles).toContain(".infusion-mode-debug-popover");
  });

  test("keeps the regular mode heading while showing a special-condition badge", () => {
    expect(infusion).toContain("telemetry.specialState");
    expect(infusion).toContain(": modeLabelKeys[mode]");
    expect(infusion).toContain("{activeSpecialState && (");
    expect(infusion).toContain('!(activeSpecialState && telemetry.runState === "running")');
    expect(infusion).toContain("{t(currentModeLabelKey)}");
    expect(infusion).toContain('className="infusion-mode-heading"');
    expect(styles).toContain(".infusion-mode-heading h2::before");
    expect(styles).toContain("font-size: clamp(1.35rem, 2.2vw, 1.85rem);");
    expect(infusion).not.toContain("activeSpecialState?.labelKey ?? modeLabelKeys[mode]");
    expect(infusion).not.toContain('t("infusion.parameters")');
  });

  test("shows program delay above a complete eight-stage progress timeline", () => {
    expect(infusion).toContain("function ProgramStageTimeline");
    expect(infusion).toContain('className="program-stage-delay"');
    expect(infusion).toContain("{telemetry.stageDelay}");
    expect(styles).toContain(".program-stage-delay");
    expect(infusion).toContain('aria-current={stage.state === "current" ? "step" : undefined}');
    expect(styles).toContain(".program-timeline");
    expect(infusion).toContain("telemetry.configuredStages - 1");
    expect(infusion).toContain('className="program-timeline-track"');
    expect(infusion).toContain('className="program-timeline-rail"');
    expect(infusion).toContain('width: `${progressPercentage}%`');
    expect(styles).toContain("width: min(calc(100% - 2.5rem), 42rem);");
    expect(styles).toContain("justify-content: space-between;");
    expect(infusion).toContain('className="program-current-stage-parameters"');
    expect(infusion).toContain('className="program-stage-tooltip"');
    expect(infusion).toContain('role="tooltip"');
    expect(infusion).toContain('stage.state !== "current"');
    expect(styles).toContain(".program-stage:hover .program-stage-tooltip");
    expect(styles).toContain(".program-current-stage-parameters");
    expect(styles).toContain(".program-stage.is-current");
    expect(infusion).not.toContain('className="program-stage-details"');
    expect(styles).not.toContain(".program-stage-details");
    expect(infusion).toContain("infusion.program.currentSummary");
    expect(styles).not.toContain("overflow-x: auto;");
    expect(infusion).toContain('{!isStandby && mode === "program" && <ProgramStageTimeline telemetry={telemetry} />}');
    expect(styles).not.toContain(".program-stage-card");
  });

  test("drives infusion motion from the calculated physical drop interval", () => {
    expect(infusion).toContain('"--infusion-drop-period": `${metrics.dropIntervalSeconds}s`');
    expect(infusion).toContain('"--infusion-progress": `${metrics.completionPercentage}%`');
    expect(styles).toContain("var(--infusion-drop-period)");
    expect(styles).not.toContain("animation: infusion-drop 1.6s");
  });
});
