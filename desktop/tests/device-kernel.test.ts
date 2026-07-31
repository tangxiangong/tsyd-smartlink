import { describe, expect, test } from "bun:test";
import { DeviceRegistry } from "../src/lib/device-kernel/registry";
import {
  createDeviceSession,
  reduceDeviceSession,
  refreshDeviceSession,
} from "../src/lib/device-kernel/session";
import type { DeviceModule, DeviceProfile } from "../src/lib/device-kernel/types";

const profile: DeviceProfile = {
  sessionId: "ble:device-1",
  transport: "bluetooth",
  address: "device-1",
  trustedDeviceId: "device-1",
  alias: "Device 1",
  advertisedName: "TSYD-DEVICE-1",
  protocolVersion: "1.0",
  profileId: 0x22,
  firmware: "1.0.0",
  productNumber: null,
};

function moduleFor(profileId: number): DeviceModule {
  return {
    id: `profile-${profileId}`,
    matches: (candidate) => candidate.profileId === profileId,
    displayName: () => `Profile ${profileId}`,
    createInitialState: () => ({
      state: { samples: 0 },
      summary: { runState: "unknown", batteryPercent: null, alarmCount: 0, lastSync: "--" },
    }),
    reduce: (state) => ({
      state: { samples: (state as { samples: number }).samples + 1 },
      summary: { runState: "running", batteryPercent: null, alarmCount: 0, lastSync: "12:00:00" },
    }),
    logs: () => [],
    View: () => null,
  };
}

describe("DeviceRegistry", () => {
  test("resolves the module from the handshake profile id", () => {
    const module = moduleFor(0x22);
    expect(new DeviceRegistry([module]).resolve(profile)?.id).toBe(module.id);
  });

  test("returns null when no model module is installed", () => {
    expect(new DeviceRegistry([]).resolve(profile)).toBeNull();
  });
});

describe("device session", () => {
  test("keeps each event inside its selected module state", () => {
    const registry = new DeviceRegistry([moduleFor(0x22)]);
    const session = createDeviceSession(profile, registry);
    const updated = reduceDeviceSession(session, {
      type: "sample",
      receivedAt: new Date("2026-07-18T12:00:00Z"),
      payload: {
        sessionId: profile.sessionId,
        depthMm: null,
        rateBpm: null,
        tidalVolumeMl: null,
        etco2Mmhg: null,
        respirationRateBpm: null,
        spo2Percent: null,
        pulseRateBpm: null,
        flags: 0,
      },
    }, registry);

    expect(updated.moduleState).toEqual({ samples: 1 });
  });

  test("does not route freshness refreshes through a module event reducer", () => {
    const registry = new DeviceRegistry([moduleFor(0x22)]);
    const session = createDeviceSession(profile, registry);

    const refreshed = refreshDeviceSession(
      session,
      new Date("2026-07-18T12:00:10Z"),
      registry,
    );

    expect(refreshed).toBe(session);
  });
});
