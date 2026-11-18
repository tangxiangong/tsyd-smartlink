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
} from "../src/lib/device-modules/infusion-pump-state";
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
      summary: "下气泡传感器故障",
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
      summary: "长时间未操作",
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
