import { describe, expect, test } from "bun:test";
import { injectionVisualization } from "../src/lib/injection-visualization";
import { advanceInjectionPreview, createInjectionPreview, patchInjectionPreview } from "../src/lib/injection-preview";

describe("injection monitor activity", () => {
  test("animates only a connected, installed, running syringe with a positive rate", () => {
    const channel = createInjectionPreview().channels[0];
    expect(injectionVisualization(channel, true).running).toBe(true);
    expect(injectionVisualization(channel, false).running).toBe(false);
    expect(injectionVisualization(undefined, true).available).toBe(false);
    for (const patch of [{ state: 0 }, { state: 2 }, { rate: 0 }, { rate: null }, { connected: false }, { installed: false }]) {
      expect(injectionVisualization({ ...channel, live: { ...channel.live!, ...patch } }, true).running).toBe(false);
    }
  });
  test("liquid and plunger proportions follow data without cycling", () => {
    const first = createInjectionPreview();
    const start = injectionVisualization(first.channels[0], true).fillFraction!;
    const next = injectionVisualization(advanceInjectionPreview(first, 3600).channels[0], true).fillFraction!;
    expect(start).toBe(0.8);
    expect(next).toBe(0.3);
    expect(injectionVisualization(advanceInjectionPreview(first, 100000).channels[0], true).fillFraction).toBe(0);
    expect(injectionVisualization(first.channels[0], false).fillFraction).toBeNull();
  });
  test("unknown pressure stays unknown and the gauge stays within bounds", () => {
    const channel = createInjectionPreview().channels[0];
    expect(injectionVisualization(channel, false).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: null } }, true).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: 120 } }, true).pressurePercent).toBe(100);
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressureLimit: 0 } }, true).pressurePercent).toBeNull();
  });
});
describe("isolated preview state", () => {
  test("all eight modes and special modes update only the selected channel", () => {
    const initial = createInjectionPreview();
    for (let mode = 0; mode < 8; mode++) {
      const changed = patchInjectionPreview(initial, 1, { mode });
      expect(changed.channels[1].live?.mode).toBe(mode);
      expect(changed.channels[1].live!.rate).toBeGreaterThan(0);
      expect(changed.channels[0]).toBe(initial.channels[0]);
    }
    for (let special = 0; special < 4; special++) {
      expect(patchInjectionPreview(initial, 0, { special }).channels[0].live?.special).toBe(special);
    }
    expect(patchInjectionPreview(initial, 0, { special: 1 }).channels[0].live?.rate).toBe(1);
    expect(patchInjectionPreview(initial, 0, { special: 2 }).channels[0].live?.rate).toBe(2500);
    expect(patchInjectionPreview(initial, 0, { special: 3 }).channels[0].live?.rate).toBe(600);
    expect(patchInjectionPreview(initial, 0, { mode: 5, special: 2 }).channels[0].live?.special).toBe(0);
    expect(patchInjectionPreview(initial, 0, { mode: 1, special: 2 }).channels[0].live?.rate).toBe(100);
    expect(patchInjectionPreview(initial, 0, { mode: 7, special: 2 }).channels[0].live?.rate).toBe(50);
    expect(initial.channels[1].live?.mode).toBe(3);
  });
  test("pause freezes progress and completion never overruns", () => {
    const initial = createInjectionPreview();
    const paused = patchInjectionPreview(initial, 0, { state: 2 });
    expect(advanceInjectionPreview(paused, 60).channels[0]).toBe(paused.channels[0]);
    const running = advanceInjectionPreview(initial, 3600);
    expect(running.channels[0].live?.infused).toBe(35);
    const done = advanceInjectionPreview(initial, 100000);
    expect(done.channels[0].live?.infused).toBe(50);
    expect(done.channels[0].live?.vtbi).toBe(0);
    expect(done.channels[0].live?.remaining).toBe(0);
    expect(done.channels[0].live?.state).toBe(0);
    expect(advanceInjectionPreview(initial, -1)).toBe(initial);
  });
});
