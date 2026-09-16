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
