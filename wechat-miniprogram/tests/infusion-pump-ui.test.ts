import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  INFUSION_MODES,
  INFUSION_PUMP_LOCAL_SESSION_ID,
  INFUSION_SPECIAL_STATE_MOCKS,
  MOCK_INFUSION_TELEMETRY,
  calculateInfusionRemainingSeconds,
  calculateInfusionVisualization,
  calculateMockAccumulatedVolume,
  calculateProgramPresetVolume,
  formatInfusionDuration,
  infusionModeSupportsDropRate,
  resolveInfusionRemainingSeconds,
} from "../miniprogram/services/infusion-pump";
import {
  getAppSnapshot,
  openInfusionPumpPreviewSession,
  removeSession,
} from "../miniprogram/state/app-store";

test("infusion preview opens one reusable formal device session", () => {
  removeSession(INFUSION_PUMP_LOCAL_SESSION_ID);
  openInfusionPumpPreviewSession();
  openInfusionPumpPreviewSession();
  const sessions = getAppSnapshot().sessions.filter(
    (session) => session.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID,
  );
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]?.profile.advertisedName, "TS-1003AH");
  assert.equal(sessions[0]?.profile.alias, "输液泵");
  assert.equal(sessions[0]?.status, null);
  assert.equal(sessions[0]?.infusionTelemetry?.programStages.length, 8);
  removeSession(INFUSION_PUMP_LOCAL_SESSION_ID);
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

test("animation timing, progress, countdown and mock accumulation use the displayed values", () => {
  const metrics = calculateInfusionVisualization(MOCK_INFUSION_TELEMETRY);
  assert.equal(metrics.dropsPerMinute, 20);
  assert.equal(metrics.dropIntervalSeconds, 3);
  assert.equal(metrics.remainingVolumeMl, 463.2);
  assert.ok(Math.abs(metrics.completionPercentage - 7.36) < 0.000_001);
  assert.equal(calculateMockAccumulatedVolume(MOCK_INFUSION_TELEMETRY, 60), 37.8);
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

test("special situations keep independent values and physically different drop speeds", () => {
  assert.deepEqual(Object.keys(INFUSION_SPECIAL_STATE_MOCKS), ["kvo", "bolus", "prime"]);
  const dropPeriods = Object.values(INFUSION_SPECIAL_STATE_MOCKS).map((mock) => (
    calculateInfusionVisualization({ ...mock, dropFactorDropsPerMl: 20 }).dropIntervalSeconds
  ));
  assert.equal(new Set(dropPeriods).size, 3);
  for (const mock of Object.values(INFUSION_SPECIAL_STATE_MOCKS)) {
    assert.notEqual(resolveInfusionRemainingSeconds(mock), null);
  }
});

test("program mode totals eight stages and the headline flow matches the current stage", () => {
  assert.equal(MOCK_INFUSION_TELEMETRY.programStages.length, 8);
  assert.equal(calculateProgramPresetVolume(MOCK_INFUSION_TELEMETRY.programStages), 500);
  const current = MOCK_INFUSION_TELEMETRY.programStages.find(
    (stage) => stage.id === MOCK_INFUSION_TELEMETRY.currentStage,
  );
  assert.equal(current?.flowRateMlPerHour, MOCK_INFUSION_TELEMETRY.flowRateMlPerHour);
});

test("infusion workspace keeps desktop boundaries while using Skyline-safe mobile layout", () => {
  const workspace = readFileSync("miniprogram/pages/device/infusion-pump-workspace.tsx", "utf8");
  const styles = readFileSync("miniprogram/pages/device/infusion-pump-workspace.css", "utf8");
  const logs = readFileSync("miniprogram/pages/infusion-logs/infusion-logs.tsx", "utf8");
  const device = readFileSync("miniprogram/pages/device/device.tsx", "utf8");
  const alarms = readFileSync("miniprogram/components/realtime-alarm-center/realtime-alarm-center.tsx", "utf8");

  assert.match(device, /deviceType === "infusionPump"/);
  assert.match(device, /params\.preview === "infusion"/);
  assert.match(workspace, /showBattery=\{false\}/);
  assert.doesNotMatch(workspace, /getBatteryDetails|MetricChart/);
  assert.match(workspace, /<RealtimeAlarmCenter logs=\{session\.liveLogs\}/);
  assert.match(device, /<RealtimeAlarmCenter logs=\{session\.liveLogs\}/);
  assert.match(alarms, /3_000/);
  assert.match(alarms, /clearAllAlarms/);
  assert.match(workspace, /infusionModeSupportsDropRate/);
  assert.match(workspace, /src="\/assets\/infusion-pump-apparatus\.svg"/);
  assert.match(workspace, /setInterval\(\(\) => setMotionTimeMs\(Date\.now\(\)\), 50\)/);
  assert.match(workspace, /dropIntervalSeconds \* 1_000/);
  assert.doesNotMatch(workspace, /infusionTubePoint|infusion-flow-particle/);
  assert.match(workspace, /calculateMockAccumulatedVolume/);
  assert.match(workspace, /特殊情况/);
  assert.match(workspace, /阶段进度/);
  assert.match(workspace, /role=\{tooltip \? "tooltip" : undefined\}/);
  assert.match(styles, /\.pressure-band \.is-high[^}]*background: #ef625c/);
  assert.doesNotMatch(styles, /display:\s*grid|grid-template/);
  assert.doesNotMatch(styles, /\binset\s*:|:not\(|@media \(max-width: 360px\)/);
  assert.doesNotMatch(logs, /LogStorageBar|日志筛选|filter-/);
  assert.match(logs, /exporter\.appendLogs\(logs\)/);
});
