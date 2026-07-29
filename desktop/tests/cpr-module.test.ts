import { describe, expect, test } from "bun:test";
import { reduceCprState, shouldShowCprComparison } from "../src/lib/device-modules/cpr";
import type { BleStatusEvent, BleStreamSampleEvent, MachineLog, TrendPoint } from "../src/lib/types";

type CprStateSnapshot = {
  sample: BleStreamSampleEvent | null;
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
  };
}

describe("reduceCprState", () => {
  test("shows target-versus-actual comparison only while CPR is active", () => {
    expect(shouldShowCprComparison("idle")).toBeFalse();
    expect(shouldShowCprComparison("fault")).toBeFalse();
    expect(shouldShowCprComparison("running")).toBeTrue();
    expect(shouldShowCprComparison("paused")).toBeTrue();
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

  test("counts only realtime log events received after connection as live alerts", () => {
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
      },
      receivedAt,
    });

    const state = reduced.state as CprStateSnapshot;
    expect(state.liveLogs).toHaveLength(1);
    expect(state.storedLogs).toEqual([]);
    expect(reduced.summary.alarmCount).toBe(1);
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
      },
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });

    const state = reduced.state as CprStateSnapshot;
    expect(state.liveLogs[0]?.summary).toBe("主控与从控通信已建立，自检用时 4 ms");
    expect(reduced.summary.alarmCount).toBe(0);
  });
});
