import assert from "node:assert/strict";
import test from "node:test";
import { ConnectionAlarmHistory, connectionAlarmHistory, selectActiveAlarms, type AlarmEntry } from "../src/lib/components/alarm-aggregation";
import { AlarmLifecycle } from "../src/lib/types";

function alarm(key: string, profileId: number, sourceId: string, code: number, lifecycle: AlarmLifecycle): AlarmEntry {
  return {
    key, profileId, sourceId, deviceName: sourceId, lifecycle,
    alarm: {
      id: key, date: "2026-09-16", time: "12:00:00", level: "ERROR",
      module: "设备", event: "报警", summary: "报警", integrity: "需复核",
      source: "realtime", alarmLifecycle: lifecycle, deviceEvent: { code, arg0: 0, arg1: 0 },
    },
  };
}


for (const profileId of [1, 2, 3]) {
  test(`profile ${profileId}: reset clears the current alarm but preserves capsule history`, () => {
    const history = new ConnectionAlarmHistory();
    const current = alarm("current", profileId, "device-a", 0x030e, AlarmLifecycle.Active);
    const entries = history.update(["device-a"], [current], []);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.lifecycle, AlarmLifecycle.Transient);
    assert.deepEqual(history.update(["device-a"], [], []), entries);
    // Leaving the page does not erase this connection's records.
    assert.deepEqual(history.update(["device-b"], [], []), []);
    assert.deepEqual(history.update(["device-a"], [], []), entries);
    history.clear(entries);
    assert.deepEqual(history.update(["device-a"], [], []), []);
  });
}

test("arriving events replace observed records, while periodic reminders remain separate", () => {
  const history = new ConnectionAlarmHistory();
  const current = alarm("current", 3, "device-a", 0x030e, AlarmLifecycle.Active);
  const first = alarm("first", 3, "device-a", 0x030e, AlarmLifecycle.Transient);
  const second = alarm("second", 3, "device-a", 0x030e, AlarmLifecycle.Transient);
  assert.equal(history.update(["device-a"], [current], []).length, 1);
  assert.deepEqual(history.update(["device-a"], [current], [first]), [first]);
  assert.deepEqual(history.update(["device-a"], [current], [second, first]), [second, first]);
  assert.deepEqual(history.update(["device-a"], [], [second, first]), [second, first]);
});

test("manual clear stays cleared until a new alarm occurrence; reconnect starts fresh", () => {
  const history = new ConnectionAlarmHistory();
  const current = alarm("current", 3, "device-a", 0x030e, AlarmLifecycle.Active);
  const entries = history.update(["device-a"], [current], []);
  history.clear(entries);
  assert.deepEqual(history.update(["device-a"], [current], []), []);
  const event = alarm("event", 3, "device-a", 0x030e, AlarmLifecycle.Transient);
  assert.deepEqual(history.update(["device-a"], [current], [event]), []);
  history.update(["device-a"], [], [event]);
  assert.equal(history.update(["device-a"], [current], [event]).length, 1);
  history.reset("device-a");
  assert.deepEqual(history.update(["device-a"], [], []), []);
});

test("a reset followed by the same alarm records two occurrences", () => {
  const history = new ConnectionAlarmHistory();
  const current = alarm("current", 3, "device-a", 0x030e, AlarmLifecycle.Active);
  history.update(["device-a"], [current], []);
  history.update(["device-a"], [], []);
  assert.equal(history.update(["device-a"], [current], []).length, 2);
});

test("all channels and devices are retained without a three-toast limit", () => {
  const history = new ConnectionAlarmHistory();
  const current = [
    alarm("channel-a", 3, "pump-a", 0x030e, AlarmLifecycle.Active),
    alarm("channel-b", 3, "pump-a", 0x032e, AlarmLifecycle.Active),
    alarm("channel-c", 3, "pump-a", 0x034e, AlarmLifecycle.Active),
    alarm("other-device", 3, "pump-b", 0x030e, AlarmLifecycle.Active),
  ];
  assert.equal(history.update(["pump-a", "pump-b"], current, []).length, 4);
  assert.equal(history.update(["pump-a", "pump-b"], [], []).length, 4);
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import RealtimeAlarmCenter from "../src/lib/components/RealtimeAlarmCenter";
import { I18nProvider } from "../src/lib/i18n-react";

for (const profileId of [1, 2, 3]) {
  test(`profile ${profileId}: the shared component renders the capsule with only a current alarm`, () => {
    connectionAlarmHistory.reset("device-a");
    const current = alarm("current", profileId, "device-a", 0x030e, AlarmLifecycle.Active);
    const markup = renderToStaticMarkup(createElement(I18nProvider, {
      children: createElement(RealtimeAlarmCenter, {
        sources: [{ id: "device-a", profileId, deviceName: "设备", logs: [], currentAlarms: [current.alarm] }],
      }),
    }));
    assert.match(markup, /liquid-alarm-capsule/);
    assert.match(markup, /aria-label="[^"]*0[^\"]*1/);
  });
}


test("device-buffer eviction does not remove connection history or undo explicit clearing", () => {
  const history = new ConnectionAlarmHistory();
  const first = alarm("first", 3, "device-a", 0x030e, AlarmLifecycle.Transient);
  const second = alarm("second", 3, "device-a", 0x032e, AlarmLifecycle.Transient);
  assert.deepEqual(history.update(["device-a"], [], [first]), [first]);
  assert.deepEqual(history.update(["device-a"], [], [second]), [second, first]);
  assert.deepEqual(history.update(["device-a"], [], []), [second, first]);
  history.clear([first]);
  assert.deepEqual(history.update(["device-a"], [], [first]), [second]);
  history.reset("device-a");
  assert.deepEqual(history.update(["device-a"], [], []), []);
});


test("CPR delayed alarm logs cannot revive a reset status alarm", () => {
  const current = alarm("current", 1, "cpr-a", 0x0110, AlarmLifecycle.Active);
  const delayed = alarm("delayed", 1, "cpr-a", 0x0110, AlarmLifecycle.Transient);
  const diagnostic = alarm("diagnostic", 1, "cpr-a", 0x0607, AlarmLifecycle.Transient);
  assert.deepEqual(selectActiveAlarms([current], [delayed]).activeAlarms, [current]);
  const reset = selectActiveAlarms([], [delayed, diagnostic]);
  assert.deepEqual(reset.activeAlarms, [diagnostic]);
  assert.deepEqual(reset.shadowedEventKeys, ["delayed"]);
  const history = new ConnectionAlarmHistory();
  assert.deepEqual(history.update(["cpr-a"], [], [delayed]), [delayed]);
});
