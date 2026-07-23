import { describe, expect, test } from "bun:test";
import { reduceCprState } from "../src/lib/device-modules/cpr";
import type { BleStatusEvent, BleStreamSampleEvent, MachineLog, TrendPoint } from "../src/lib/types";

type CprStateSnapshot = {
  sample: BleStreamSampleEvent | null;
  points: TrendPoint[];
  logs: MachineLog[];
};

const sample: BleStreamSampleEvent = {
  sessionId: "ble:test",
  depthMm: null,
  rateBpm: 100,
  tidalVolumeMl: 500,
  etco2Mmhg: null,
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

  test("merges verified stored history into the device log list", () => {
    const history: MachineLog = {
      id: "stored-20260723-1",
      date: "2026-07-23",
      time: "10:00:00",
      level: "INFO",
      module: "系统",
      event: "开机",
      summary: "设备开机",
      rawText: "设备开机",
      integrity: "已校验",
    };

    const reduced = reduceCprState(null, {
      type: "history",
      payload: [history],
      receivedAt: new Date(2026, 6, 23, 10, 0, 1),
    });

    expect((reduced.state as CprStateSnapshot).logs).toEqual([history]);
  });
});
