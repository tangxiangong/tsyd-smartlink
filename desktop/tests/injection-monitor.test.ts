import { describe, expect, test } from "bun:test";
import { injectionVisualization } from "../src/lib/injection-visualization";
import { emptyInjectionState } from "../src/lib/injection-protocol";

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
    expect(injectionVisualization(channel, true).running).toBe(true);
    expect(injectionVisualization(channel, false).running).toBe(false);
    expect(injectionVisualization(undefined, true).available).toBe(false);
    for (const patch of [{ state: 0 }, { state: 2 }, { rate: 0 }, { rate: null }, { connected: false }, { installed: false }]) {
      expect(injectionVisualization({ ...channel, live: { ...channel.live!, ...patch } }, true).running).toBe(false);
    }
  });

  test("liquid and plunger proportions follow telemetry without cycling", () => {
    const channel = activeChannel();
    expect(injectionVisualization(channel, true).fillFraction).toBe(0.8);
    expect(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 15, infused: 35 },
    }, true).fillFraction).toBe(0.3);
    expect(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 0, infused: 50 },
    }, true).fillFraction).toBe(0);
    expect(injectionVisualization(channel, false).fillFraction).toBeNull();
  });

  test("unknown pressure stays unknown and the gauge stays within bounds", () => {
    const channel = activeChannel();
    expect(injectionVisualization(channel, false).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: null } }, true).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: 120 } }, true).pressurePercent).toBe(100);
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressureLimit: 0 } }, true).pressurePercent).toBeNull();
  });
});
