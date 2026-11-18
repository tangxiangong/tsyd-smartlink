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
  test("unknown syringe size never displays the configured default brand", () => {
    const channel = activeChannel();
    channel.brand = "Default brand";
    for (const state of [1, 2]) {
      channel.live = { ...channel.live!, state, syringeSize: null };
      expect(injectionVisualization(channel, true).syringeLabel).toBe("unknown");
      channel.live.syringeSize = 50;
      expect(injectionVisualization(channel, true).syringeLabel).toBe("Default brand · 50 mL");
      channel.live.syringeSize = null;
      expect(injectionVisualization(channel, true).syringeLabel).toBe("unknown");
    }
    channel.live!.state = 0;
    expect(injectionVisualization(channel, true).syringeLabel).toBe("--");
    expect(injectionVisualization(channel, false).syringeLabel).toBe("--");
  });

  test("only running and paused channels expose treatment parameters", () => {
    const channel = activeChannel();
    for (const state of [0, 1, 2]) {
      const current = { ...channel, live: { ...channel.live!, state } };
      const metrics = injectionVisualization(current, true);
      expect(metrics.available).toBe(true);
      expect(metrics.showData).toBe(state !== 0);
      expect(metrics.fillFraction).toBe(state === 0 ? null : 0.8);
      expect(metrics.pressurePercent).toBe(state === 0 ? null : 50);
      expect(injectionVisualization(current, false).showData).toBe(false);
      expect(injectionVisualization({ ...current, live: { ...current.live, connected: false } }, true).showData).toBe(false);
    }
  });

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
