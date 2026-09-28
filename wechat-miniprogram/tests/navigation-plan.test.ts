import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DEVICE_ROUTE as device, OVERVIEW_ROUTE as home, planNavigation } from "../miniprogram/services/navigation-plan";
const logs = "workspace/logs/logs";
describe("native page history", () => {
  test("pushes device and logs while preserving the parent", () => {
    assert.deepEqual(planNavigation([home], `/${device}`), { kind: "push", url: `/${device}` });
    assert.deepEqual(planNavigation([home, device], `/${logs}`), { kind: "push", url: `/${logs}` });
  });
  test("returns to the retained device or overview instead of duplicating it", () => {
    assert.deepEqual(planNavigation([home, device, logs], `/${device}?tab=device`), { kind: "back", delta: 1 });
    assert.deepEqual(planNavigation([home, device, logs], `/${home}`), { kind: "back", delta: 2 });
    assert.deepEqual(planNavigation([home, device], `/${device}`), { kind: "stay" });
  });
  test("replaces a sibling log route and supplies a root for direct entry", () => {
    const next = "/workspace/injection-logs/injection-logs";
    assert.deepEqual(planNavigation([home, device, logs], next), { kind: "replace", url: next });
    assert.deepEqual(planNavigation([logs], `/${device}?tab=device`), { kind: "replace", url: `/${device}?tab=device` });
    assert.deepEqual(planNavigation([logs], `/${home}`), { kind: "root", url: `/${home}` });
  });
});
