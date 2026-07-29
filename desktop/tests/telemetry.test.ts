import { describe, expect, test } from "bun:test";
import { buildTelemetryTrendPoint } from "../src/lib/telemetry";
import type { BleStreamSampleEvent, BleTargetsEvent, TrendPoint } from "../src/lib/types";

const emptySample: BleStreamSampleEvent = {
  sessionId: "ble:test",
  depthMm: null,
  rateBpm: null,
  tidalVolumeMl: null,
  etco2Mmhg: null,
  respirationRateBpm: null,
  spo2Percent: null,
  pulseRateBpm: null,
  flags: 0,
};

describe("buildTelemetryTrendPoint", () => {
  test("keeps missing realtime values empty instead of inventing chart data", () => {
    const previous: TrendPoint = {
      minute: "10:00",
      depth: 31,
      rate: 105,
      tidalVolume: 500,
      etco2: 35,
      targetDepth: 30,
      targetRate: 100,
      targetTidalVolume: 500,
    };

    expect(
      buildTelemetryTrendPoint({
        minute: "10:01",
        sample: emptySample,
        targets: null,
        previous,
      }),
    ).toEqual({
      minute: "10:01",
      depth: null,
      rate: null,
      tidalVolume: null,
      etco2: null,
      targetDepth: 30,
      targetRate: 100,
      targetTidalVolume: 500,
      anomaly: undefined,
    });
  });

  test("uses current frame values and target values when present", () => {
    const sample: BleStreamSampleEvent = {
      sessionId: "ble:test",
      depthMm: 32.5,
      rateBpm: 110,
      tidalVolumeMl: 480,
      etco2Mmhg: 36.5,
      respirationRateBpm: 18,
      spo2Percent: 98,
      pulseRateBpm: 75,
      flags: 0x000B,
    };
    const targets: BleTargetsEvent = {
      sessionId: "ble:test",
      targetDepthMm: 30,
      targetRateBpm: 100,
      targetTidalVolumeMl: 500,
    };

    expect(
      buildTelemetryTrendPoint({
        minute: "10:02",
        sample,
        targets,
      }),
    ).toEqual({
      minute: "10:02",
      depth: 32.5,
      rate: 110,
      tidalVolume: 480,
      etco2: 36.5,
      targetDepth: 30,
      targetRate: 100,
      targetTidalVolume: 500,
      anomaly: "标志 0xB",
    });
  });

  test("clears previous targets when current target frame marks them unknown", () => {
    const previous: TrendPoint = {
      minute: "10:02",
      depth: 32,
      rate: 108,
      tidalVolume: 480,
      etco2: 36,
      targetDepth: 30,
      targetRate: 100,
      targetTidalVolume: 500,
    };
    const targets: BleTargetsEvent = {
      sessionId: "ble:test",
      targetDepthMm: null,
      targetRateBpm: null,
      targetTidalVolumeMl: null,
    };

    expect(
      buildTelemetryTrendPoint({
        minute: "10:03",
        sample: emptySample,
        targets,
        previous,
      }),
    ).toMatchObject({
      targetDepth: null,
      targetRate: null,
      targetTidalVolume: null,
    });
  });
});
