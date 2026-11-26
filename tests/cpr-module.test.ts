import { HISTORY_EXPORT_BATCH_SIZE, HISTORY_PAGE_SIZE, historyTargetPage, historyTotalPages } from "../src/lib/historical-logs";
import { describe, expect, test } from "bun:test";
import {
  CPR_WIFI_SAMPLE_STALE_AFTER_MS,
  CPR_WIFI_PULSE_OX_STALE_AFTER_MS,
  cprModule,
  createCprCurrentAlarm,
  refreshCprState,
  reduceCprState,
  shouldShowCprComparison,
  shouldShowCprMode,
} from "../src/lib/device-modules/cpr-state";
import { AlarmLifecycle, type BleStatusEvent, type BleStreamSampleEvent, type MachineLog, type TrendPoint } from "../src/lib/types";

type CprStateSnapshot = {
  sample: BleStreamSampleEvent | null;
  lastPulseOxSampleAtMs: number | null;
  points: TrendPoint[];
  liveLogs: MachineLog[];
  storedLogs: MachineLog[];
};

const sample: BleStreamSampleEvent = {
  sessionId: "ble:test",
  depthMm: null,
  rateBpm: 100,
  tidalVolumeMl: 500,
  etco2Mmhg: null,
  respirationRateBpm: null,
  spo2Percent: null,
  pulseRateBpm: null,
  flags: 0x0006,
};

function status(state: BleStatusEvent["state"]): BleStatusEvent {
  return {
    sessionId: "ble:test",
    state,
    mode: "15:2",
    runtimeSeconds: 0,
    batteryPercent: null,
    faultCode: state === "fault" ? 0x0101 : 0,
    chargeState: "notCharging",
  };
}

describe("reduceCprState", () => {
  test("keeps interactive history paging bounded and export streaming batched", () => {
    expect(HISTORY_PAGE_SIZE).toBe(10);
    expect(HISTORY_EXPORT_BATCH_SIZE).toBe(50);
    expect(HISTORY_PAGE_SIZE).toBeLessThan(HISTORY_EXPORT_BATCH_SIZE);
  });

  test("derives the visible log page total from device storage records", () => {
    expect(historyTotalPages(null)).toBeNull();
    expect(historyTotalPages(undefined)).toBeNull();
    expect(historyTotalPages(0)).toBe(1);
    expect(historyTotalPages(10)).toBe(1);
    expect(historyTotalPages(11)).toBe(2);
    expect(historyTotalPages(101)).toBe(11);
  });

  test("targets numbered history pages and clamps them to the counted range", () => {
    expect(historyTargetPage(7, 2, 12)).toBe(7);
    expect(historyTargetPage("next", 12, 12)).toBe(12);
    expect(historyTargetPage("previous", 1, 12)).toBe(1);
    expect(historyTargetPage(9, 2, 4)).toBe(4);
  });

  test("shows target-versus-actual comparison only while CPR is active", () => {
    expect(shouldShowCprComparison("idle")).toBeFalse();
    expect(shouldShowCprComparison("fault")).toBeFalse();
    expect(shouldShowCprComparison("running")).toBeTrue();
    expect(shouldShowCprComparison("paused")).toBeTrue();
  });

  test("shows the compression mode only while CPR is active", () => {
    expect(shouldShowCprMode("idle")).toBeFalse();
    expect(shouldShowCprMode("fault")).toBeFalse();
    expect(shouldShowCprMode("running")).toBeTrue();
    expect(shouldShowCprMode("paused")).toBeTrue();
  });

  test("does not display or chart samples while the device is faulted", () => {
    const faulted = reduceCprState(null, { type: "status", payload: status("fault"), receivedAt: new Date(2026, 6, 21, 16, 0, 0) });
    const afterSample = reduceCprState(faulted.state, { type: "sample", payload: sample, receivedAt: new Date(2026, 6, 21, 16, 0, 1) });
    const state = afterSample.state as CprStateSnapshot;

    expect(state.sample).toBeNull();
    expect(state.points).toEqual([]);
    expect(afterSample.summary.alarmCount).toBe(1);
  });

  test("accepts actual samples only during a run and clears them when the run stops", () => {
    const running = reduceCprState(null, { type: "status", payload: status("running"), receivedAt: new Date(2026, 6, 21, 16, 0, 0) });
    const sampled = reduceCprState(running.state, { type: "sample", payload: sample, receivedAt: new Date(2026, 6, 21, 16, 0, 1) });
    const stopped = reduceCprState(sampled.state, { type: "status", payload: status("idle"), receivedAt: new Date(2026, 6, 21, 16, 0, 2) });
    const state = stopped.state as CprStateSnapshot;

    expect((sampled.state as CprStateSnapshot).points[0]?.minute).toBe("16:00:01");
    expect(state.sample).toBeNull();
    expect(state.points).toHaveLength(1);
  });

  test("keeps CO2 sensor readings available in standby without exposing compression values", () => {
    const idle = reduceCprState(null, { type: "status", payload: status("idle"), receivedAt: new Date(2026, 6, 21, 16, 0, 0) });
    const afterSample = reduceCprState(idle.state, {
      type: "sample",
      payload: { ...sample, etco2Mmhg: 36, respirationRateBpm: 18, flags: 0x4F },
      receivedAt: new Date(2026, 6, 21, 16, 0, 1),
    });
    const state = afterSample.state as CprStateSnapshot;

    expect(state.sample?.depthMm).toBeNull();
    expect(state.sample?.rateBpm).toBeNull();
    expect(state.sample?.tidalVolumeMl).toBeNull();
    expect(state.sample?.etco2Mmhg).toBe(36);
    expect(state.sample?.respirationRateBpm).toBe(18);
  });

  test("keeps WiFi pulse oximeter readings available while CPR is idle", () => {
    const sessionId = "wifi:172.20.10.3:18080";
    const idle = reduceCprState(null, {
      type: "status",
      payload: { ...status("idle"), sessionId },
      receivedAt: new Date(2026, 7, 15, 12, 0, 0),
    });
    const afterSample = reduceCprState(idle.state, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        spo2Percent: 98,
        pulseRateBpm: 72,
        flags: 0x30,
      },
      receivedAt: new Date(2026, 7, 15, 12, 0, 1),
    });
    const state = afterSample.state as CprStateSnapshot;

    expect(state.sample).toMatchObject({
      sessionId,
      spo2Percent: 98,
      pulseRateBpm: 72,
    });
  });

  test("keeps the latest WiFi pulse oximeter reading across frames with other sensor cadence", () => {
    const sessionId = "wifi:172.20.10.3:18080";
    const receivedAt = new Date(2026, 7, 15, 12, 0, 1);
    const withPulseOx = reduceCprState(null, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        spo2Percent: 98,
        pulseRateBpm: 72,
        flags: 0x30,
      },
      receivedAt,
    });
    const withLaterCo2 = reduceCprState(withPulseOx.state, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        etco2Mmhg: 36,
        respirationRateBpm: 18,
        flags: 0x48,
      },
      receivedAt: new Date(receivedAt.getTime() + 200),
    });

    expect((withLaterCo2.state as CprStateSnapshot).sample).toMatchObject({
      etco2Mmhg: 36,
      respirationRateBpm: 18,
      spo2Percent: 98,
      pulseRateBpm: 72,
    });
  });

  test("does not reuse an old pulse field when a new PO frame contains only SpO2", () => {
    const sessionId = "wifi:172.20.10.3:18080";
    const receivedAt = new Date(2026, 7, 15, 12, 0, 1);
    const complete = reduceCprState(null, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        spo2Percent: 98,
        pulseRateBpm: 72,
        flags: 0x30,
      },
      receivedAt,
    });
    const partial = reduceCprState(complete.state, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        spo2Percent: 97,
        pulseRateBpm: null,
        flags: 0x10,
      },
      receivedAt: new Date(receivedAt.getTime() + 200),
    });

    expect((partial.state as CprStateSnapshot).sample).toMatchObject({
      spo2Percent: 97,
      pulseRateBpm: null,
    });
  });

  test("clears retained WiFi pulse oximeter readings after their own freshness window", () => {
    const sessionId = "wifi:172.20.10.3:18080";
    const receivedAt = new Date(2026, 7, 15, 12, 0, 1);
    const withPulseOx = reduceCprState(null, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        spo2Percent: 98,
        pulseRateBpm: 72,
        flags: 0x30,
      },
      receivedAt,
    });
    const withEmptyFrames = reduceCprState(withPulseOx.state, {
      type: "sample",
      payload: {
        ...sample,
        sessionId,
        rateBpm: null,
        tidalVolumeMl: null,
        flags: 0,
      },
      receivedAt: new Date(receivedAt.getTime() + CPR_WIFI_PULSE_OX_STALE_AFTER_MS + 1),
    });

    expect((withEmptyFrames.state as CprStateSnapshot).sample).toBeNull();
  });

  test("clears stale WiFi auxiliary readings even when no further status arrives", () => {
    const receivedAt = new Date(2026, 6, 21, 16, 0, 1);
    const idle = reduceCprState(null, {
      type: "status",
      payload: { ...status("idle"), sessionId: "wifi:192.168.4.1:18080" },
      receivedAt: new Date(receivedAt.getTime() - 1_000),
    });
    const sampled = reduceCprState(idle.state, {
      type: "sample",
      payload: {
        ...sample,
        sessionId: "wifi:192.168.4.1:18080",
        etco2Mmhg: 0,
        respirationRateBpm: 0,
        spo2Percent: 98,
        pulseRateBpm: 72,
      },
      receivedAt,
    });

    const stillFresh = refreshCprState(
      sampled.state,
      new Date(receivedAt.getTime() + CPR_WIFI_SAMPLE_STALE_AFTER_MS),
    );
    expect((stillFresh.state as CprStateSnapshot).sample?.etco2Mmhg).toBe(0);

    const expired = refreshCprState(
      stillFresh.state,
      new Date(receivedAt.getTime() + CPR_WIFI_SAMPLE_STALE_AFTER_MS + 1),
    );
    expect((expired.state as CprStateSnapshot).sample).toBeNull();
  });

  test("does not apply the WiFi freshness watchdog to Bluetooth samples", () => {
    const receivedAt = new Date(2026, 6, 21, 16, 0, 1);
    const idle = reduceCprState(null, {
      type: "status",
      payload: status("idle"),
      receivedAt: new Date(receivedAt.getTime() - 1_000),
    });
    const sampled = reduceCprState(idle.state, {
      type: "sample",
      payload: { ...sample, etco2Mmhg: 36, respirationRateBpm: 18 },
      receivedAt,
    });
    const afterTick = refreshCprState(
      sampled.state,
      new Date(receivedAt.getTime() + 60_000),
    );

    expect((afterTick.state as CprStateSnapshot).sample?.etco2Mmhg).toBe(36);
  });

  test("keeps verified stored history out of live connection alerts", () => {
    const history: MachineLog = {
      id: "stored-20260723-1",
      date: "2026-07-23",
      time: "10:00:00",
      level: "INFO",
      module: "系统",
      event: "开机",
      summary: "设备开机",
      integrity: "已校验",
    };

    const reduced = reduceCprState(null, {
      type: "history",
      payload: [history],
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });

    const state = reduced.state as CprStateSnapshot;
    expect(state.storedLogs).toEqual([history]);
    expect(state.liveLogs).toEqual([]);
    expect(reduced.summary.alarmCount).toBe(0);
  });

  test("keeps the combined log reference stable across telemetry-only updates", () => {
    const history: MachineLog = {
      id: "stored-20260723-1",
      date: "2026-07-23",
      time: "10:00:00",
      level: "INFO",
      module: "系统",
      event: "开机",
      summary: "设备开机",
      integrity: "已校验",
    };
    const withHistory = reduceCprState(null, {
      type: "history",
      payload: [history],
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });
    const before = cprModule.logs(withHistory.state);
    const afterStatus = reduceCprState(withHistory.state, {
      type: "status",
      payload: status("idle"),
      receivedAt: new Date(2026, 6, 23, 10, 0, 2),
    });

    expect(cprModule.logs(afterStatus.state)).toBe(before);
  });

  test("keeps realtime warning history without counting it as a current alarm", () => {
    const receivedAt = new Date(2026, 6, 23, 10, 0, 1);
    const reduced = reduceCprState(null, {
      type: "log",
      payload: {
        sessionId: "wifi:192.168.4.1:18080",
        level: "WARN",
        module: "电池",
        eventName: "低电量",
        code: 0x0301,
        arg0: 19,
        arg1: 0,
        summary: "电池电量过低",
        alarmLifecycle: AlarmLifecycle.Transient,
      },
      receivedAt,
    });

    const state = reduced.state as CprStateSnapshot;
    expect(state.liveLogs).toHaveLength(1);
    expect(state.storedLogs).toEqual([]);
    expect(reduced.summary.alarmCount).toBe(0);
    expect(state.liveLogs[0]?.alarmLifecycle).toBe(AlarmLifecycle.Transient);
  });

  test("exposes STATUS faults as active alarms that cannot become history events", () => {
    const reduced = reduceCprState(null, {
      type: "status",
      payload: status("fault"),
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });
    expect(cprModule.alarms?.(reduced.state, "zh-CN")).toMatchObject({
      logs: [],
      currentAlarm: {
        id: "cpr-current-alarm-257",
        alarmLifecycle: AlarmLifecycle.Active,
        event: "按压硬件故障",
        deviceEvent: { code: 0x0101 },
      },
    });
  });

  test("shows realtime info events without counting them as alarms", () => {
    const reduced = reduceCprState(null, {
      type: "log",
      payload: {
        sessionId: "wifi:192.168.4.1:18080",
        level: "INFO",
        module: "系统",
        eventName: "从控通信就绪",
        code: 0x0604,
        arg0: 5,
        arg1: 4,
        summary: "主控与从控通信已建立，自检用时 4 ms",
        alarmLifecycle: AlarmLifecycle.Transient,
      },
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });

    const state = reduced.state as CprStateSnapshot;
    expect(state.liveLogs[0]?.summary).toBe("主控与从控通信已建立，自检用时 4 ms");
    expect(reduced.summary.alarmCount).toBe(0);
  });
});


test("new MCC status alarms preserve severity and clear on recovery", () => {
  for (const code of [0x010c,0x010d,0x010e,0x010f,0x0304,0x0305,0x0404,0x0503]) {
    const alarm = createCprCurrentAlarm(code, "12:00:00", "zh-CN");
    expect(alarm?.alarmLifecycle).toBe(AlarmLifecycle.Active);
    expect(alarm?.level).toBe([0x010d,0x010e,0x0304,0x0404,0x0503].includes(code) ? "WARN" : "ERROR");
    expect(alarm?.event).not.toBe("设备状态数据异常");
  }
  expect(createCprCurrentAlarm(0, "12:00:01", "zh-CN")).toBeNull();
});


test("device reset clears CPR current alarms and counts while preserving received history", () => {
  for (const transport of ["ble", "wifi"]) {
    const sessionId = `${transport}:test`;
    const faulted = reduceCprState(null, {
      type: "status", payload: { ...status("fault"), sessionId, faultCode: 0x0110 },
      receivedAt: new Date(2026, 9, 16, 12, 0, 0),
    });
    const notified = reduceCprState(faulted.state, {
      type: "log", payload: {
        sessionId, level: "ERROR", module: "按压控制", eventName: "按压异常",
        code: 0x0110, arg0: 0, arg1: 0, summary: "按压异常",
        alarmLifecycle: AlarmLifecycle.Transient,
      }, receivedAt: new Date(2026, 9, 16, 12, 0, 1),
    });
    expect(notified.summary.alarmCount).toBe(1);
    const reset = reduceCprState(notified.state, {
      type: "status", payload: { ...status("idle"), sessionId },
      receivedAt: new Date(2026, 9, 16, 12, 0, 2),
    });
    expect(reset.summary.alarmCount).toBe(0);
    expect(cprModule.alarms?.(reset.state, "zh-CN")?.currentAlarm).toBeNull();
    expect(cprModule.logs(reset.state)).toHaveLength(1);
    const delayed = reduceCprState(reset.state, {
      type: "log", payload: {
        sessionId, level: "ERROR", module: "按压控制", eventName: "按压异常",
        code: 0x0110, arg0: 0, arg1: 0, summary: "按压异常",
        alarmLifecycle: AlarmLifecycle.Transient,
      }, receivedAt: new Date(2026, 9, 16, 12, 0, 3),
    });
    expect(delayed.summary.alarmCount).toBe(0);
  }
});

for (const sessionId of ["ble:test", "wifi:test"]) {
  test(`${sessionId} preserves completed cycle depths including repeats and zero`, () => {
    let current = reduceCprState(null, {
      type: "status", payload: { ...status("running"), sessionId }, receivedAt: new Date(1000),
    }).state;
    for (const [index, depthMm] of [null, 32, 32, 29, 0, null].entries()) {
      current = reduceCprState(current, {
        type: "sample",
        payload: { ...sample, sessionId, depthMm, flags: depthMm === null ? 2 : 3 },
        receivedAt: new Date(1100 + index * 100),
      }).state;
      const snapshot = current as CprStateSnapshot;
      expect(snapshot.sample?.depthMm).toBe(depthMm);
      expect(snapshot.points.at(-1)?.depth).toBe(depthMm);
    }
  });
}
