import { expect, test } from "bun:test";
import { createDeviceSession, deviceRegistry, type DeviceProfile } from "../src/lib/device-kernel";
import { autoScannedList } from "../src/lib/device-selection";

for (const profileId of [2, 3]) {
  test(`serial Profile ${profileId} has no demo telemetry or alarms`, () => {
    const profile: DeviceProfile = {
      sessionId: `serial:${profileId}`, transport: "serial", address: "test-port",
      trustedDeviceId: null, alias: "test", advertisedName: "test", profileId,
      protocolVersion: "TSH1", firmware: "1.0.0", productNumber: null,
    };
    const session = createDeviceSession(profile, deviceRegistry);
    expect(session.moduleId).not.toBe("unsupported");
    expect(session.moduleState).toBeNull();
    expect(session.summary).toEqual({ runState: "unknown", batteryPercent: null, alarmCount: 0, lastSync: "--" });
    expect(session.profile.trustedDeviceId).toBeNull();
  });
}

test("serial selection does not start wireless discovery", () => {
  expect(autoScannedList("serial", "ble")).toBeNull();
  expect(autoScannedList("serial", "softap")).toBeNull();
});
