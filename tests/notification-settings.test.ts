import assert from "node:assert/strict";
import test from "node:test";
import { defaultNotificationSettings, loadNotificationSettings, notificationDeviceTypes, saveNotificationSettings, systemNotificationEnabled } from "../src/lib/notification-settings";

function memoryStorage(initial: string | null = null) {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? initial,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("all six device and severity combinations are enabled by default", () => {
  const settings = loadNotificationSettings(memoryStorage());
  for (const profileId of [1, 2, 3]) {
    assert.equal(systemNotificationEnabled(settings, profileId, "WARN"), true);
    assert.equal(systemNotificationEnabled(settings, profileId, "ERROR"), true);
    assert.equal(systemNotificationEnabled(settings, profileId, "INFO"), false);
  }
});

test("each switch persists independently across reloads", () => {
  for (const [index, device] of notificationDeviceTypes.entries()) {
    for (const level of ["warning", "fault"] as const) {
      const storage = memoryStorage();
      const settings = defaultNotificationSettings();
      settings[device][level] = false;
      saveNotificationSettings(settings, storage);
      const restored = loadNotificationSettings(storage);
      assert.deepEqual(restored, settings);
      for (const profileId of [1, 2, 3]) {
        for (const severity of ["WARN", "ERROR"] as const) {
          assert.equal(systemNotificationEnabled(restored, profileId, severity),
            !(profileId === index + 1 && severity === (level === "warning" ? "WARN" : "ERROR")));
        }
      }
      restored[device][level] = true;
      saveNotificationSettings(restored, storage);
      assert.deepEqual(loadNotificationSettings(storage), defaultNotificationSettings());
    }
  }
});

test("missing or invalid settings default to enabled without losing valid switches", () => {
  for (const raw of ["invalid JSON", "null", "[]", "false", "{}"]) {
    assert.deepEqual(loadNotificationSettings(memoryStorage(raw)), defaultNotificationSettings());
  }
  assert.deepEqual(loadNotificationSettings(memoryStorage(JSON.stringify({
    cpr: { warning: false, fault: "false" }, infusion: null, injection: { fault: false },
  }))), {
    cpr: { warning: false, fault: true }, infusion: { warning: true, fault: true }, injection: { warning: true, fault: false },
  });
});

test("unavailable storage defaults to enabled and failed writes are surfaced", () => {
  const storage = {
    getItem: () => { throw Error("unavailable"); },
    setItem: () => { throw Error("unavailable"); },
  };
  assert.deepEqual(loadNotificationSettings(storage), defaultNotificationSettings());
  assert.throws(() => saveNotificationSettings(defaultNotificationSettings(), storage), /unavailable/);
});
