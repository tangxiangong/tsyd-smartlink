import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  INFUSION_MODES,
  calculateInfusionRemainingSeconds,
  calculateInfusionVisualization,
  calculateProgramPresetVolume,
  formatInfusionDuration,
  infusionModeSupportsDropRate,
  resolveInfusionRemainingSeconds,
} from "../miniprogram/services/infusion-pump";
import {
  selectActiveAlarms,
  type AlarmEntry,
} from "../miniprogram/components/realtime-alarm-center/alarm-aggregation";
import {
  addSession,
  getAlarmCount,
  getAppSnapshot,
  hydrateAppStore,
  removeSession,
} from "../miniprogram/state/app-store";
import { infusionPumpDisplayModel } from "../miniprogram/services/device-identification";
import { emitTransportEvent } from "../miniprogram/transports/transport-events";
import { AlarmLifecycle, type DeviceProfile, type InfusionProgramStage, type StatusEvent } from "../miniprogram/services/types";

function alarmEntry(
  key: string,
  profileId: number,
  sourceId: string,
  code: number,
  lifecycle: AlarmLifecycle,
): AlarmEntry {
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

test("production mini-program contains no infusion mock session or preview entry", () => {
  const overview = readFileSync("miniprogram/pages/overview/overview.tsx", "utf8");
  const device = readFileSync("miniprogram/workspace/device/device.tsx", "utf8");
  const workspace = readFileSync("miniprogram/workspace/device/infusion-pump-workspace.tsx", "utf8");
  const store = readFileSync("miniprogram/state/app-store.ts", "utf8");
  const service = readFileSync("miniprogram/services/infusion-pump.ts", "utf8");
  for (const source of [overview, device, workspace, store, service]) {
    assert.doesNotMatch(source, /local:infusion-pump|openInfusionPumpPreviewSession|MOCK_INFUSION|createInfusionPumpMockLogs/);
  }
  assert.match(overview, /"报警设备"/);
  assert.doesNotMatch(overview, /infusion-preview-button|输液泵 UI（临时）/);
  assert.doesNotMatch(device, /previewInfusion|params\.preview/);
  assert.doesNotMatch(workspace, /infusion-debug-|UI 预览/);
});

test("infusion monitor and logs retain the shared battery indicator", () => {
  for (const file of ["miniprogram/workspace/device/infusion-pump-workspace.tsx", "miniprogram/workspace/logs/logs.tsx"]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /DeviceWorkspaceHeader/);
    assert.doesNotMatch(source, /showBattery=/);
  }
});

test("same-device current-alarm events stay in history without a duplicate toast", () => {
  const alarms = readFileSync(
    "miniprogram/components/realtime-alarm-center/realtime-alarm-center.tsx",
    "utf8",
  );
  const selection = selectActiveAlarms(
    [alarmEntry("current", 2, "pump-a", 0x0211, AlarmLifecycle.Active)],
    [
      alarmEntry("same-event", 2, "pump-a", 0x0211, AlarmLifecycle.Transient),
      alarmEntry("other-profile", 1, "pump-a", 0x0211, AlarmLifecycle.Transient),
      alarmEntry("other-device", 2, "pump-b", 0x0211, AlarmLifecycle.Transient),
      alarmEntry("other-code", 2, "pump-a", 0x020c, AlarmLifecycle.Transient),
    ],
    5,
  );

  assert.deepEqual(selection.activeAlarms.map((item) => item.key), [
    "current",
    "other-profile",
    "other-device",
    "other-code",
  ]);
  assert.equal(selection.activeAlarms[0]?.lifecycle, AlarmLifecycle.Active);
  assert.deepEqual(selection.shadowedEventKeys, ["same-event"]);
  assert.match(alarms, /selectActiveAlarms\(/);
  assert.match(alarms, /shadowedEventKeySignature/);
  assert.doesNotMatch(alarms, /currentAlarmKeys/);
  assert.doesNotMatch(alarms, /alarm\.deviceEvent\?\.code !== currentCode/);
  assert.doesNotMatch(alarms, /同码 LOG_EVENT 仍作为每周期一次的临时提醒叠放/);
});

test("a shadowed transient alarm cannot reappear after device reset", () => {
  const current = alarmEntry("current", 2, "pump-a", 0x0211, AlarmLifecycle.Active);
  const sameEvent = alarmEntry("same-event", 2, "pump-a", 0x0211, AlarmLifecycle.Transient);
  const selection = selectActiveAlarms([current], [sameEvent]);
  const remainingEvents = [sameEvent].filter(
    (entry) => !selection.shadowedEventKeys.includes(entry.key),
  );

  assert.deepEqual(selectActiveAlarms([], remainingEvents).activeAlarms, []);
});

test("real profile 2 session bootstraps STATUS and never falls back to mock telemetry", async () => {
  hydrateAppStore();
  const profile: DeviceProfile = {
    sessionId: "wifi:pump-state",
    transport: "wifi",
    address: "192.0.2.1:18080",
    alias: "输液泵",
    advertisedName: "TS-1003BH0001",
    protocolVersion: "1.0",
    profileId: 2,
    firmware: "1.0",
    productNumber: "TS-1003BH0001",
  };
  const status: StatusEvent = {
    sessionId: profile.sessionId,
    state: "idle",
    mode: "unknown",
    runtimeSeconds: 42,
    batteryPercent: 27,
    faultCode: 12,
    chargeState: "charging",
  };

  emitTransportEvent({
    type: "infusion",
    sessionId: profile.sessionId,
    payload: { generation: 9, flowRateMlPerHour: 999 },
  });
  addSession(profile, status);
  let session = getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId);
  assert.deepEqual(session?.infusionTelemetry && {
    runState: session.infusionTelemetry.runState,
    runtimeSeconds: session.infusionTelemetry.runtimeSeconds,
    batteryPercent: session.infusionTelemetry.batteryPercent,
    faultCode: session.infusionTelemetry.faultCode,
    chargeState: session.infusionTelemetry.chargeState,
    flowRateMlPerHour: session.infusionTelemetry.flowRateMlPerHour,
    pressureKpa: session.infusionTelemetry.pressureKpa,
    heaterSetTemperatureC: session.infusionTelemetry.heaterSetTemperatureC,
    drugConcentrationMgPerMl: session.infusionTelemetry.drugConcentrationMgPerMl,
  }, {
    runState: "idle",
    runtimeSeconds: 42,
    batteryPercent: 27,
    faultCode: 12,
    chargeState: "charging",
    flowRateMlPerHour: 0,
    pressureKpa: null,
    heaterSetTemperatureC: null,
    drugConcentrationMgPerMl: null,
  });
  assert.equal(session?.logStorageStatus, "loading");
  assert.equal(session && getAlarmCount(session), 1);

  emitTransportEvent({
    type: "infusion",
    sessionId: profile.sessionId,
    payload: { generation: 1, runState: "idle", faultCode: 20 },
  });
  session = getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId);
  assert.equal(session?.infusionTelemetry?.faultCode, 20);
  assert.equal(session?.infusionTelemetry?.runState, "idle");
  assert.equal(session && getAlarmCount(session), 1);

  emitTransportEvent({
    type: "log",
    payload: {
      sessionId: profile.sessionId,
      level: "WARN",
      module: "输液泵",
      eventName: "长时间未操作",
      code: 0x0214,
      arg0: 0,
      arg1: 0,
      summary: "设备报警：长时间未操作",
      alarmLifecycle: AlarmLifecycle.Transient,
    },
  });
  session = getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId);
  assert.equal(session && getAlarmCount(session), 1);
  assert.equal(session?.liveLogs.length, 1);

  await new Promise((resolve) => setTimeout(resolve, 2));
  emitTransportEvent({
    type: "log",
    payload: {
      sessionId: profile.sessionId,
      level: "WARN",
      module: "输液泵",
      eventName: "长时间未操作",
      code: 0x0214,
      arg0: 0,
      arg1: 0,
      summary: "设备报警：长时间未操作",
      alarmLifecycle: AlarmLifecycle.Transient,
    },
  });
  session = getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId);
  assert.equal(session?.liveLogs.length, 2);
  assert.notEqual(session?.liveLogs[0]?.id, session?.liveLogs[1]?.id);

  emitTransportEvent({
    type: "infusion",
    sessionId: profile.sessionId,
    payload: {
      generation: 1,
      flowRateMlPerHour: 88,
      configuredStages: 8,
      currentStage: 2,
      textChunk: { kind: "drug", total: 1, offset: 0, bytes: [65] },
      programStage: { index: 2, configured: true, durationSeconds: 60, volumeMl: 10, flowRateMlPerHour: 20 },
    },
  });
  emitTransportEvent({
    type: "infusion",
    sessionId: profile.sessionId,
    payload: { generation: 2, mode: "program" },
  });
  emitTransportEvent({
    type: "infusion",
    sessionId: profile.sessionId,
    payload: {
      runState: "running",
      runtimeSeconds: 84,
      batteryPercent: 61,
      faultCode: 0,
      chargeState: "complete",
    },
  });
  session = getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId);
  assert.deepEqual(session?.infusionTelemetry && {
    flowRateMlPerHour: session.infusionTelemetry.flowRateMlPerHour,
    runtimeSeconds: session.infusionTelemetry.runtimeSeconds,
    batteryPercent: session.infusionTelemetry.batteryPercent,
    faultCode: session.infusionTelemetry.faultCode,
    chargeState: session.infusionTelemetry.chargeState,
    configuredStages: session.infusionTelemetry.configuredStages,
    currentStage: session.infusionTelemetry.currentStage,
    drug: session.infusionTelemetry.drug,
    programStages: session.infusionTelemetry.programStages,
  }, {
    flowRateMlPerHour: 88,
    runtimeSeconds: 84,
    batteryPercent: 61,
    faultCode: 0,
    chargeState: "complete",
    configuredStages: 0,
    currentStage: 0,
    drug: "",
    programStages: [],
  });
  assert.equal(session && getAlarmCount(session), 0);
  removeSession(profile.sessionId);
});

test("Wi-Fi infusion model prefers HELLO product number and never fabricates AH", () => {
  assert.equal(infusionPumpDisplayModel("TS-1003B0001", "192.0.2.1:18080"), "TS-1003B");
  assert.equal(infusionPumpDisplayModel("TS-1003BH0001", "192.0.2.1:18080"), "TS-1003BH");
  assert.equal(infusionPumpDisplayModel(null, "TS-1003A0001"), "TS-1003A");
  assert.equal(infusionPumpDisplayModel("UNKNOWN-1", "192.0.2.1:18080"), "输液泵");
  const wifi = readFileSync("miniprogram/transports/wifi-transport.ts", "utf8");
  assert.match(wifi, /advertisedName: info\.productNumber \?\? info\.model/);
  const controller = readFileSync("miniprogram/services/device-controller.ts", "utf8");
  assert.match(controller, /advertisedName: connected\.advertisedName/);
});

test("all eight desktop infusion modes are available with the same drop-rate rules", () => {
  assert.deepEqual(INFUSION_MODES, [
    "dropRate",
    "volume",
    "weight",
    "drugLibrary",
    "program",
    "timeVolume",
    "neonatal",
    "micro",
  ]);
  for (const mode of ["weight", "drugLibrary", "program"] as const) {
    assert.equal(infusionModeSupportsDropRate(mode), false);
  }
  assert.equal(infusionModeSupportsDropRate("volume"), true);
});

test("animation timing, progress and countdown use device telemetry values", () => {
  const metrics = calculateInfusionVisualization({
    flowRateMlPerHour: 60,
    dropFactorDropsPerMl: 20,
    presetVolumeMl: 500,
    accumulatedVolumeMl: 36.8,
  });
  assert.equal(metrics.dropsPerMinute, 20);
  assert.equal(metrics.dropIntervalSeconds, 3);
  assert.equal(metrics.remainingVolumeMl, 463.2);
  assert.ok(Math.abs(metrics.completionPercentage - 7.36) < 0.000_001);
  assert.equal(formatInfusionDuration(27_738), "07:42:18");
  assert.equal(formatInfusionDuration(null), "--:--:--");
  assert.equal(calculateInfusionRemainingSeconds({
    flowRateMlPerHour: 60,
    presetVolumeMl: 500,
    accumulatedVolumeMl: 50,
  }), 27_000);
  assert.equal(resolveInfusionRemainingSeconds({
    remainingTimeSeconds: null,
    flowRateMlPerHour: 60,
    presetVolumeMl: 500,
    accumulatedVolumeMl: 50,
  }), 27_000);
});

test("program mode totals stages supplied by the device", () => {
  const stages: InfusionProgramStage[] = [
    { id: 1, volumeMl: 50, durationSeconds: 1_800, flowRateMlPerHour: 100 },
    { id: 2, volumeMl: 60, durationSeconds: 3_600, flowRateMlPerHour: 60 },
  ];
  assert.equal(calculateProgramPresetVolume(stages), 110);
});

test("infusion workspace keeps desktop boundaries while using Skyline-safe mobile layout", () => {
  const workspace = readFileSync("miniprogram/workspace/device/infusion-pump-workspace.tsx", "utf8");
  const styles = readFileSync("miniprogram/workspace/device/infusion-pump-workspace.css", "utf8");
  const logs = readFileSync("miniprogram/workspace/infusion-logs/infusion-logs.tsx", "utf8");
  const device = readFileSync("miniprogram/workspace/device/device.tsx", "utf8");
  const alarms = readFileSync("miniprogram/components/realtime-alarm-center/realtime-alarm-center.tsx", "utf8");

  assert.match(device, /deviceType === "infusionPump"/);
  assert.doesNotMatch(device, /params\.preview|openInfusionPumpPreviewSession/);
  assert.doesNotMatch(workspace, /showBattery=\{false\}/);
  assert.doesNotMatch(workspace, /getBatteryDetails|MetricChart/);
  assert.match(workspace, /<RealtimeAlarmCenter sourceId=\{session\.profile\.sessionId\} profileId=\{session\.profile\.profileId\} logs=\{session\.liveLogs\} currentAlarm=\{currentAlarm\}/);
  assert.match(device, /<RealtimeAlarmCenter[\s\S]{0,100}profileId=\{session\.profile\.profileId\}[\s\S]{0,100}logs=\{session\.liveLogs\}[\s\S]{0,160}currentAlarm=\{createCprCurrentAlarm/);
  assert.match(alarms, /3_000/);
  assert.match(alarms, /clearAllAlarms/);
  assert.match(alarms, /entry\.lifecycle === AlarmLifecycle\.Transient/);
  assert.match(alarms, /alarm\.alarmLifecycle === AlarmLifecycle\.Active/);
  assert.match(alarms, /alarm\.alarmLifecycle === AlarmLifecycle\.Transient/);
  assert.doesNotMatch(alarms, /persistent/);
  const overview = readFileSync("miniprogram/pages/overview/overview.tsx", "utf8");
  const logsPage = readFileSync("miniprogram/workspace/logs/logs.tsx", "utf8");
  assert.match(overview, /sources=\{alarmSources\}/);
  assert.match(overview, /showDeviceName/);
  assert.match(overview, /deviceName: session\.profile\.alias/);
  assert.match(overview, /profileId: session\.profile\.profileId/);
  assert.match(overview, /online\.filter\(\(session\) => getAlarmCount\(session\) > 0\)\.length/);
  assert.match(alarms, /className="alarm-toast-copy"/);
  assert.match(logsPage, /<RealtimeAlarmCenter/);
  assert.match(logsPage, /profileId=\{storageSession\.profile\.profileId\}/);
  assert.match(logsPage, /logs=\{storageSession\.liveLogs\}/);
  assert.match(workspace, /infusionModeSupportsDropRate/);
  assert.match(workspace, /src="\/assets\/infusion-pump-apparatus\.svg"/);
  assert.match(workspace, /setInterval\(\(\) => setMotionTimeMs\(Date\.now\(\)\), 50\)/);
  assert.match(workspace, /dropIntervalSeconds \* 1_000/);
  assert.doesNotMatch(workspace, /infusionTubePoint|infusion-flow-particle/);
  assert.doesNotMatch(workspace, /Mock|mock|infusion-debug-/);
  assert.match(workspace, /阶段进度/);
  assert.match(workspace, /role=\{tooltip \? "tooltip" : undefined\}/);
  assert.match(styles, /\.pressure-band \.is-high[^}]*background: #ef625c/);
  assert.doesNotMatch(styles, /display:\s*grid|grid-template/);
  assert.doesNotMatch(styles, /\binset\s*:|:not\(|@media \(max-width: 360px\)/);
  assert.match(logs, /<LogsPage requiredProfileId=\{2\}/);
  assert.doesNotMatch(logs, /getSessionLogs|paginateLogs|appendLogs/);
  const controller = readFileSync("miniprogram/services/device-controller.ts", "utf8");
  assert.match(controller, /void loadBleLogStorage\(profile\.address\)/);
  assert.match(controller, /void loadWifiLogStorage\(profile\.address\)/);
  assert.doesNotMatch(controller, /profile\.profileId === 1[\s\S]{0,80}load(?:Ble|Wifi)LogStorage/);
});
