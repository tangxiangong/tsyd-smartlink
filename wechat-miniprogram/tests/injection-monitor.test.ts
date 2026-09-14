import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { injectionVisualization } from "../miniprogram/services/injection-visualization";
import { advanceInjectionPreview, createInjectionPreview, patchInjectionPreview } from "../miniprogram/services/injection-preview";

describe("injection monitor activity", () => {
  test("animates only a connected, installed, running syringe with a positive rate", () => {
    const channel = createInjectionPreview().channels[0];
    assert.equal(injectionVisualization(channel, true).running, true);
    assert.equal(injectionVisualization(channel, false).running, false);
    assert.equal(injectionVisualization(undefined, true).available, false);
    for (const patch of [{ state: 0 }, { state: 2 }, { rate: 0 }, { rate: null }, { connected: false }, { installed: false }]) {
      assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, ...patch } }, true).running, false);
    }
  });
  test("liquid and plunger proportions follow data without cycling", () => {
    const first = createInjectionPreview();
    const start = injectionVisualization(first.channels[0], true).fillFraction!;
    const next = injectionVisualization(advanceInjectionPreview(first, 3600).channels[0], true).fillFraction!;
    assert.equal(start, 0.8);
    assert.equal(next, 0.3);
    assert.equal(injectionVisualization(advanceInjectionPreview(first, 100000).channels[0], true).fillFraction, 0);
    assert.equal(injectionVisualization(first.channels[0], false).fillFraction, null);
  });
  test("unknown pressure stays unknown and the gauge stays within bounds", () => {
    const channel = createInjectionPreview().channels[0];
    assert.equal(injectionVisualization(channel, false).pressurePercent, null);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: null } }, true).pressurePercent, null);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: 120 } }, true).pressurePercent, 100);
    assert.equal(injectionVisualization({ ...channel, live: { ...channel.live!, pressureLimit: 0 } }, true).pressurePercent, null);
  });
});
describe("isolated preview state", () => {
  test("all eight modes and special modes update only the selected channel", () => {
    const initial = createInjectionPreview();
    for (let mode = 0; mode < 8; mode++) {
      const changed = patchInjectionPreview(initial, 1, { mode });
      assert.equal(changed.channels[1].live?.mode, mode);
      assert.ok(changed.channels[1].live!.rate! > 0);
      assert.equal(changed.channels[0], initial.channels[0]);
    }
    for (let special = 0; special < 4; special++) {
      assert.equal(patchInjectionPreview(initial, 0, { special }).channels[0].live?.special, special);
    }
    assert.equal(patchInjectionPreview(initial, 0, { special: 1 }).channels[0].live?.rate, 1);
    assert.equal(patchInjectionPreview(initial, 0, { special: 2 }).channels[0].live?.rate, 2500);
    assert.equal(patchInjectionPreview(initial, 0, { special: 3 }).channels[0].live?.rate, 600);
    assert.equal(patchInjectionPreview(initial, 0, { mode: 5, special: 2 }).channels[0].live?.special, 0);
    assert.equal(patchInjectionPreview(initial, 0, { mode: 1, special: 2 }).channels[0].live?.rate, 100);
    assert.equal(patchInjectionPreview(initial, 0, { mode: 7, special: 2 }).channels[0].live?.rate, 50);
    assert.equal(initial.channels[1].live?.mode, 3);
  });
  test("pause freezes progress and completion never overruns", () => {
    const initial = createInjectionPreview();
    const paused = patchInjectionPreview(initial, 0, { state: 2 });
    assert.equal(advanceInjectionPreview(paused, 60).channels[0], paused.channels[0]);
    const running = advanceInjectionPreview(initial, 3600);
    assert.equal(running.channels[0].live?.infused, 35);
    const done = advanceInjectionPreview(initial, 100000);
    assert.equal(done.channels[0].live?.infused, 50);
    assert.equal(done.channels[0].live?.vtbi, 0);
    assert.equal(done.channels[0].live?.remaining, 0);
    assert.equal(done.channels[0].live?.state, 0);
    assert.equal(advanceInjectionPreview(initial, -1), initial);
  });
});
