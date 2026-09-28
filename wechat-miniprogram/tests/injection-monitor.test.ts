import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { injectionVisualization } from "../miniprogram/services/injection-visualization";
import { emptyInjectionState } from "../miniprogram/protocol/injection-protocol";

function activeChannel() {
  const channel = emptyInjectionState().channels[0]!;
  channel.live = {
    connected: true,
    installed: true,
    activated: true,
    mode: 0,
    state: 1,
    special: 0,
    alarm: 0,
    rate: 100,
    vtbi: 40,
    infused: 10,
    remaining: 1800,
    pressure: 50,
    pressureLimit: 100,
    syringeSize: 50,
    doseUnit: null,
    concentrationUnit: null,
  };
  return channel;
}

describe("injection monitor activity", () => {
  test("unknown syringe size never displays the configured default brand", () => {
    const channel = activeChannel();
    channel.brand = "Default brand";
    for (const state of [1, 2]) {
      channel.live = { ...channel.live!, state, syringeSize: null };
      assert.equal(injectionVisualization(channel, true).syringeLabel, "unknown");
      channel.live.syringeSize = 50;
      assert.equal(injectionVisualization(channel, true).syringeLabel, "Default brand · 50 mL");
      channel.live.syringeSize = null;
      assert.equal(injectionVisualization(channel, true).syringeLabel, "unknown");
    }
    channel.live!.state = 0;
    assert.equal(injectionVisualization(channel, true).syringeLabel, "--");
    assert.equal(injectionVisualization(channel, false).syringeLabel, "--");
  });

  test("only running and paused channels expose treatment parameters", () => {
    const channel = activeChannel();
    for (const state of [0, 1, 2]) {
      const current = { ...channel, live: { ...channel.live!, state } };
      const metrics = injectionVisualization(current, true);
      assert.equal(metrics.available, true);
      assert.equal(metrics.showData, state !== 0);
      assert.equal(metrics.fillFraction, state === 0 ? null : 0.8);
      assert.equal(metrics.pressurePercent, state === 0 ? null : 50);
      assert.equal(injectionVisualization(current, false).showData, false);
      assert.equal(injectionVisualization({ ...current, live: { ...current.live, connected: false } }, true).showData, false);
    }
  });

  test("animates only a connected, installed, running syringe with a positive rate", () => {
    const channel = activeChannel();
    assert.equal(injectionVisualization(channel, true).running, true);
    assert.equal(injectionVisualization(channel, false).running, false);
    assert.equal(injectionVisualization(undefined, true).available, false);
    for (const patch of [{ state: 0 }, { state: 2 }, { rate: 0 }, { rate: null }, { connected: false }, { installed: false }]) {
      assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, ...patch } }, true).running, false);
    }
  });

  test("liquid and plunger proportions follow telemetry without cycling", () => {
    const channel = activeChannel();
    assert.equal(injectionVisualization(channel, true).fillFraction, 0.8);
    assert.equal(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 15, infused: 35 },
    }, true).fillFraction, 0.3);
    assert.equal(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 0, infused: 50 },
    }, true).fillFraction, 0);
    assert.equal(injectionVisualization(channel, false).fillFraction, null);
  });

  test("unknown pressure stays unknown and the gauge stays within bounds", () => {
    const channel = activeChannel();
    assert.equal(injectionVisualization(channel, false).pressurePercent, null);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: null } }, true).pressurePercent, null);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: 120 } }, true).pressurePercent, 100);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressureLimit: 0 } }, true).pressurePercent, null);
  });
});

import { readFileSync } from "node:fs";
import { addSession, getAppSnapshot, getSessionRunState, getAlarmCount, hydrateAppStore, removeSession } from "../miniprogram/state/app-store";
import { emitTransportEvent } from "../miniprogram/transports/transport-events";
import { createInjectionCurrentAlarms } from "../miniprogram/services/injection-pump";

test("shared connection cards track injection state and live channel reconnection without reloading", () => {
  hydrateAppStore();
  const profile = { sessionId: "ble:injection-monitor", transport: "bluetooth" as const, address: "monitor", alias: "微量注射泵", advertisedName: "TS-1002CH", profileId: 3, firmware: "1.0", protocolVersion: "1.0", productNumber: "TS-1002CH" };
  addSession(profile);
  const session = () => getAppSnapshot().sessions.find((item) => item.profile.sessionId === profile.sessionId)!;
  try {
    assert.equal(getSessionRunState(session()), undefined);
    for (const [state, label] of [[0, "idle"], [1, "running"], [2, "paused"]] as const) {
      emitTransportEvent({ type: "injection", sessionId: profile.sessionId, payload: { kind: "status", status: { state, channelCount: 3, runtimeSeconds: 0, batteryMv: 12000, faultCode: 0, chargeState: 0 } } });
      assert.equal(getSessionRunState(session()), label);
    }
    for (const connected of [true, false, true]) {
      emitTransportEvent({ type: "injection", sessionId: profile.sessionId, payload: { kind: "live", channel: 1, generation: 1, live: { ...activeChannel().live!, connected, alarm: 14 } } });
      assert.equal(session().injectionTelemetry!.channels[1]!.live!.connected, connected);
      assert.equal(getAlarmCount(session()), connected ? 1 : 0);
      assert.equal(createInjectionCurrentAlarms(session().injectionTelemetry, "12:00:00").length, connected ? 1 : 0);
    }
  } finally { removeSession(profile.sessionId); }
  const view = readFileSync("miniprogram/workspace/device/injection-pump-workspace.tsx", "utf8");
  assert.match(view, /state\?\.channels\[index\]\?\.live\?\.connected \? <Channel/);
  assert.match(view, /setInterval\(\(\) => void poll\(\), 5000\)/);
  assert.doesNotMatch(view, /className="injection-alarm"/);
  const overview = readFileSync("miniprogram/pages/overview/overview.tsx", "utf8");
  assert.match(overview, /const runState = getSessionRunState\(session\)/);
});
