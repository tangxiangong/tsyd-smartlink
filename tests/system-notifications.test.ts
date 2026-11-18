import assert from "node:assert/strict";
import test from "node:test";
import { createSystemNotifier, SystemAlarmTracker } from "../src/lib/system-alarm-tracker";
import { AlarmLifecycle, type MachineLog } from "../src/lib/types";
import type { RealtimeAlarmSource } from "../src/lib/components/RealtimeAlarmCenter";
import { defaultNotificationSettings, notificationDeviceTypes } from "../src/lib/notification-settings";

function alarm(id: string, lifecycle = AlarmLifecycle.Active, level: MachineLog["level"] = "ERROR"): MachineLog {
  return { id, date: "2026-09-27", time: "12:00:00", level, module: "设备", event: "报警",
    summary: "报警", integrity: "需复核", source: "realtime", alarmLifecycle: lifecycle,
    deviceEvent: { code: 0x030e, arg0: 0, arg1: 0 } };
}
function source(currentAlarms: MachineLog[] = [], logs: MachineLog[] = [], id = "a"): RealtimeAlarmSource {
  return { id, profileId: 3, deviceName: id, currentAlarms, logs };
}

test("active alarms notify once, survive rerenders, and notify again after recovery", () => {
  const tracker = new SystemAlarmTracker();
  const active = alarm("active");
  assert.equal(tracker.update([source([active])]).length, 1);
  assert.equal(tracker.update([source([{ ...active, summary: "translated" }])]).length, 0);
  assert.equal(tracker.update([source()]).length, 0);
  assert.equal(tracker.update([source([active])]).length, 1);
});

test("history is not replayed; new warnings notify and informational logs do not", () => {
  const tracker = new SystemAlarmTracker();
  const old = alarm("old", AlarmLifecycle.Transient);
  assert.equal(tracker.update([source([], [old])]).length, 0);
  const warning = alarm("new", AlarmLifecycle.Transient, "WARN");
  const info = alarm("info", AlarmLifecycle.Transient, "INFO");
  assert.deepEqual(tracker.update([source([], [warning, info, old])]).map((entry) => entry.alarm), [warning]);
  assert.equal(tracker.update([source([], [warning, info, old])]).length, 0);
});

test("status and log event deduplicate in either arrival order", () => {
  const active = alarm("active");
  const event = alarm("event", AlarmLifecycle.Transient);
  for (const eventFirst of [false, true]) {
    const tracker = new SystemAlarmTracker();
    tracker.update([source()]);
    assert.equal(tracker.update([eventFirst ? source([], [event]) : source([active])]).length, 1);
    assert.equal(tracker.update([source([active], [event])]).length, 0);
    tracker.update([source([], [event])]);
    assert.equal(tracker.update([source([active], [event])]).length, 1);
  }
});

test("all devices notify independently; disconnection releases their tracking state", () => {
  const tracker = new SystemAlarmTracker();
  const sources = ["a", "b", "c", "d"].map((id) => source([alarm("active")], [], id));
  assert.equal(tracker.update(sources).length, 4);
  assert.equal(tracker.update(sources).length, 0);
  tracker.update([]);
  assert.equal(tracker.update(sources).length, 4);
});

test("an old transient event cannot suppress a later active alarm after a healthy snapshot", () => {
  const tracker = new SystemAlarmTracker();
  const event = alarm("event", AlarmLifecycle.Transient);
  tracker.update([source()]);
  assert.equal(tracker.update([source([], [event])]).length, 1);
  tracker.update([source([], [event])]);
  assert.equal(tracker.update([source([alarm("active")], [event])]).length, 1);
});

test("notification switches filter active and transient alarms for each device and severity", () => {
  for (const [index, device] of notificationDeviceTypes.entries()) {
    for (const level of ["warning", "fault"] as const) {
      for (const lifecycle of [AlarmLifecycle.Active, AlarmLifecycle.Transient]) {
        const tracker = new SystemAlarmTracker();
        const settings = defaultNotificationSettings();
        settings[device][level] = false;
        const sources = [1, 2, 3].map((profileId) => ({ ...source([], [], `${profileId}`), profileId }));
        tracker.update(sources, settings);
        const alerts = [alarm("warning", lifecycle, "WARN"), alarm("fault", lifecycle, "ERROR")];
        const updated = sources.map((entry) => ({ ...entry,
          currentAlarms: lifecycle === AlarmLifecycle.Active ? alerts : [],
          logs: lifecycle === AlarmLifecycle.Transient ? alerts : [],
        }));
        const notifications = tracker.update(updated, settings);
        assert.equal(notifications.length, 5);
        assert.equal(notifications.some((entry) => entry.deviceName === String(index + 1)
          && entry.alarm.level === (level === "warning" ? "WARN" : "ERROR")), false);
        settings[device][level] = true;
        assert.equal(tracker.update(updated, settings).length, 0);
        tracker.update(sources, settings);
        assert.equal(tracker.update(updated, settings).length, lifecycle === AlarmLifecycle.Active ? 6 : 0);
      }
    }
  }
});

test("muted transient events still deduplicate their following active snapshot", () => {
  const tracker = new SystemAlarmTracker();
  const settings = defaultNotificationSettings();
  settings.injection.fault = false;
  tracker.update([source()], settings);
  const event = alarm("event", AlarmLifecycle.Transient);
  assert.equal(tracker.update([source([], [event])], settings).length, 0);
  settings.injection.fault = true;
  assert.equal(tracker.update([source([alarm("active")], [event])], settings).length, 0);
  tracker.update([source([], [event])], settings);
  assert.equal(tracker.update([source([alarm("active")], [event])], settings).length, 1);
});

test("preference-only updates cannot consume the correlation for an unchanged device snapshot", () => {
  for (const muted of [false, true]) {
    const tracker = new SystemAlarmTracker();
    const settings = defaultNotificationSettings();
    settings.injection.fault = !muted;
    tracker.update([source()], settings);
    const event = alarm("event", AlarmLifecycle.Transient);
    const snapshot = [source([], [event])];
    assert.equal(tracker.update(snapshot, settings).length, muted ? 0 : 1);
    settings.injection.fault = true;
    settings.cpr.warning = false;
    assert.equal(tracker.update(snapshot, settings).length, 0);
    settings.cpr.fault = false;
    assert.equal(tracker.update(snapshot, settings).length, 0);
    assert.equal(tracker.update([source([alarm("active")], [event])], settings).length, 0);
    tracker.update([source([], [event])], settings);
    assert.equal(tracker.update([source([alarm("active")], [event])], settings).length, 1);
  }
});

test("a failed permission request can be retried by a later notification", async () => {
  let requests = 0;
  let sends = 0;
  const notify = createSystemNotifier({ available: () => true, granted: async () => false,
    request: async () => { if (++requests === 1) throw Error("temporary failure"); return "granted"; },
    send: () => { sends++; } });
  await notify({ title: "a", body: "a" });
  await notify({ title: "b", body: "b" });
  assert.equal(sends, 1);
});

test("a prior grant does not override a subsequently revoked permission", async () => {
  let sends = 0;
  let requests = 0;
  const notify = createSystemNotifier({ available: () => true, granted: async () => false,
    request: async () => { requests++; return "granted"; }, send: () => { sends++; } });
  await notify({ title: "a", body: "a" });
  await notify({ title: "b", body: "b" });
  assert.equal(sends, 1);
  assert.equal(requests, 1);
});

test("concurrent notifications share permission request; rejection is not repeatedly prompted", async () => {
  for (const granted of [false, true]) {
    let requests = 0;
    let sends = 0;
    const notify = createSystemNotifier({ available: () => true, granted: async () => false,
      request: async () => { requests++; return granted ? "granted" : "denied"; },
      send: () => { sends++; } });
    await Promise.all([notify({ title: "a", body: "a" }), notify({ title: "b", body: "b" })]);
    assert.equal(requests, 1);
    assert.equal(sends, granted ? 2 : 0);
  }
});

test("browser preview skips native APIs, and settings permission changes are honored", async () => {
  let available = false;
  let granted = false;
  let checks = 0;
  let sends = 0;
  const notify = createSystemNotifier({ available: () => available,
    granted: async () => { checks++; return granted; }, request: async () => "denied",
    send: () => { sends++; } });
  await notify({ title: "a", body: "a" });
  assert.equal(checks, 0);
  available = true;
  await notify({ title: "a", body: "a" });
  granted = true;
  await notify({ title: "a", body: "a" });
  assert.equal(sends, 1);
});

test("permission and delivery failures never reject into the alarm flow", async () => {
  for (const failure of ["granted", "request", "send"]) {
    const notify = createSystemNotifier({ available: () => true,
      granted: async () => { if (failure === "granted") throw Error("check failed"); return false; },
      request: async () => { if (failure === "request") throw Error("request failed"); return "granted"; },
      send: async () => { throw Error("send failed"); } });
    await assert.doesNotReject(notify({ title: "a", body: "a" }));
  }
});
