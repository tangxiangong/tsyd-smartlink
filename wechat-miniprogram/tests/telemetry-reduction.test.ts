import assert from "node:assert/strict";
import test from "node:test";
import {
  reduceSessionSample,
  reduceSessionStatus,
  WIFI_PULSE_OX_STALE_AFTER_MS,
  WIFI_SAMPLE_STALE_AFTER_MS,
} from "../miniprogram/state/app-store";
import type { DeviceSession, StatusEvent, StreamSampleEvent } from "../miniprogram/services/types";

const WIFI_SESSION_ID = "wifi:192.168.1.8:18080";
const BLE_SESSION_ID = "ble:AA:BB:CC";

function session(sessionId: string, overrides: Partial<DeviceSession> = {}): DeviceSession {
  return {
    connectionId: 1,
    profile: {
      sessionId,
      transport: sessionId.startsWith("wifi:") ? "wifi" : "bluetooth",
      address: "192.168.1.8:18080",
      alias: "TS-3003E12345678",
      advertisedName: "TS-3003E12345678",
      protocolVersion: "1.0",
      profileId: 1,
      firmware: "1.0.0",
      productNumber: "12345678",
    },
    connectionState: "connected",
    status: null,
    sample: null,
    targets: null,
    points: [],
    liveLogs: [],
    storedLogs: [],
    logStorage: null,
    logStorageStatus: "ready",
    lastSync: "--",
    lastSampleAtMs: null,
    lastPulseOxSampleAtMs: null,
    ...overrides,
  };
}

function sample(sessionId: string, overrides: Partial<StreamSampleEvent> = {}): StreamSampleEvent {
  return {
    sessionId,
    depthMm: null,
    rateBpm: null,
    tidalVolumeMl: null,
    etco2Mmhg: null,
    respirationRateBpm: null,
    spo2Percent: null,
    pulseRateBpm: null,
    flags: 0,
    ...overrides,
  };
}

function status(sessionId: string, overrides: Partial<StatusEvent> = {}): StatusEvent {
  return {
    sessionId,
    state: "idle",
    mode: "unknown",
    runtimeSeconds: 0,
    batteryPercent: 80,
    faultCode: 0,
    chargeState: "notCharging",
    ...overrides,
  };
}

test("a stale WiFi telemetry stream drops the retained sample on the next status", () => {
  const current = session(WIFI_SESSION_ID, {
    sample: sample(WIFI_SESSION_ID, { etco2Mmhg: 38, spo2Percent: 97, pulseRateBpm: 74 }),
    lastSampleAtMs: 1_000,
    lastPulseOxSampleAtMs: 1_000,
  });

  const next = reduceSessionStatus(current, status(WIFI_SESSION_ID), 1_000 + WIFI_SAMPLE_STALE_AFTER_MS + 1);

  assert.equal(next.sample, null);
});

test("WiFi pulse oximeter readings expire on status without expiring the CO2 sensor", () => {
  const current = session(WIFI_SESSION_ID, {
    sample: sample(WIFI_SESSION_ID, { etco2Mmhg: 38, spo2Percent: 97, pulseRateBpm: 74 }),
    // The stream itself is alive; only the pulse oximeter has gone quiet.
    lastSampleAtMs: 20_000,
    lastPulseOxSampleAtMs: 1_000,
  });

  const next = reduceSessionStatus(
    current,
    status(WIFI_SESSION_ID),
    1_000 + WIFI_PULSE_OX_STALE_AFTER_MS + 1,
  );

  assert.deepEqual(
    { etco2: next.sample?.etco2Mmhg, spo2: next.sample?.spo2Percent, pulse: next.sample?.pulseRateBpm },
    { etco2: 38, spo2: null, pulse: null },
  );
});

test("Bluetooth sessions never expire a retained sample on cadence", () => {
  const current = session(BLE_SESSION_ID, {
    sample: sample(BLE_SESSION_ID, { spo2Percent: 97, pulseRateBpm: 74 }),
    lastSampleAtMs: 1_000,
    lastPulseOxSampleAtMs: 1_000,
  });

  const next = reduceSessionStatus(current, status(BLE_SESSION_ID), 10_000_000);

  assert.deepEqual(
    { spo2: next.sample?.spo2Percent, pulse: next.sample?.pulseRateBpm },
    { spo2: 97, pulse: 74 },
  );
});

test("WiFi samples carry pulse oximeter readings across unrelated sensor frames", () => {
  const current = session(WIFI_SESSION_ID, {
    sample: sample(WIFI_SESSION_ID, { spo2Percent: 97, pulseRateBpm: 74 }),
    lastSampleAtMs: 1_000,
    lastPulseOxSampleAtMs: 1_000,
  });

  const next = reduceSessionSample(
    current,
    sample(WIFI_SESSION_ID, { etco2Mmhg: 38 }),
    1_000 + WIFI_PULSE_OX_STALE_AFTER_MS,
  );

  assert.deepEqual(
    { etco2: next.sample?.etco2Mmhg, spo2: next.sample?.spo2Percent, pulse: next.sample?.pulseRateBpm },
    { etco2: 38, spo2: 97, pulse: 74 },
  );
  // A frame without pulse oximeter data must not extend the retention window.
  assert.equal(next.lastPulseOxSampleAtMs, 1_000);
});

test("WiFi samples stop carrying pulse oximeter readings past the retention window", () => {
  const current = session(WIFI_SESSION_ID, {
    sample: sample(WIFI_SESSION_ID, { spo2Percent: 97, pulseRateBpm: 74 }),
    lastSampleAtMs: 1_000,
    lastPulseOxSampleAtMs: 1_000,
  });

  const next = reduceSessionSample(
    current,
    sample(WIFI_SESSION_ID, { etco2Mmhg: 38 }),
    1_000 + WIFI_PULSE_OX_STALE_AFTER_MS + 1,
  );

  assert.deepEqual(
    { spo2: next.sample?.spo2Percent, pulse: next.sample?.pulseRateBpm },
    { spo2: null, pulse: null },
  );
});

test("an incoming pulse oximeter reading restarts the retention window", () => {
  const current = session(WIFI_SESSION_ID, { lastSampleAtMs: 1_000, lastPulseOxSampleAtMs: null });

  const next = reduceSessionSample(current, sample(WIFI_SESSION_ID, { spo2Percent: 95 }), 4_000);

  assert.equal(next.lastPulseOxSampleAtMs, 4_000);
  assert.equal(next.sample?.spo2Percent, 95);
});

test("idle sessions keep compression metrics blank and drop sensorless samples", () => {
  const current = session(WIFI_SESSION_ID, { lastSampleAtMs: 1_000, lastPulseOxSampleAtMs: 1_000 });

  const withCompression = reduceSessionSample(
    current,
    sample(WIFI_SESSION_ID, { depthMm: 52, rateBpm: 110, tidalVolumeMl: 500, etco2Mmhg: 38 }),
    1_500,
  );
  assert.deepEqual(
    {
      depth: withCompression.sample?.depthMm,
      rate: withCompression.sample?.rateBpm,
      tidal: withCompression.sample?.tidalVolumeMl,
      etco2: withCompression.sample?.etco2Mmhg,
    },
    { depth: null, rate: null, tidal: null, etco2: 38 },
  );

  const withoutSensors = reduceSessionSample(
    current,
    sample(WIFI_SESSION_ID, { depthMm: 52, rateBpm: 110 }),
    1_500,
  );
  assert.equal(withoutSensors.sample, null);
});

for (const sessionId of [BLE_SESSION_ID, WIFI_SESSION_ID]) {
  test(`${sessionId} preserves completed cycle depths including repeats and zero`, () => {
    let current = session(sessionId, { status: status(sessionId, { state: "running" }) });
    for (const [index, depthMm] of [null, 32, 32, 29, 0, null].entries()) {
      current = reduceSessionSample(current, sample(sessionId, {
        depthMm, rateBpm: 100, flags: depthMm === null ? 2 : 3,
      }), 1100 + index * 100);
      assert.equal(current.sample?.depthMm, depthMm);
      assert.equal(current.points[current.points.length - 1]?.depth, depthMm);
    }
  });
}
