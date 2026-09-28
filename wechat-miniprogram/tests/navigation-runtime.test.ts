import { test } from "node:test";
import assert from "node:assert/strict";
import { createNavigator } from "../miniprogram/services/navigation-runtime";

function setup() {
  const calls: string[] = [];
  let finish!: () => void;
  let fail!: (error: Error) => void;
  let routes = ["pages/overview/overview", "workspace/device/device", "workspace/injection-logs/injection-logs"];
  const navigation = createNavigator({
    routes: () => routes,
    back: async () => {
      calls.push("back");
      await new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
      routes = routes.slice(0, -1);
      calls.push("unloaded");
    },
    root: async () => {}, replace: async () => {}, push: async () => {},
    selectTab: (tab) => { calls.push(tab); },
  });
  return { navigation, calls, finish: () => finish(), fail: () => fail(new Error("navigation failed")) };
}

test("selects another device only after the old log page has unloaded", async () => {
  const s = setup();
  const pending = s.navigation.navigate("/workspace/device/device?tab=device", () => s.calls.push("selected"));
  await Promise.resolve();
  assert.deepEqual(s.calls, ["back"]);
  s.finish(); await pending;
  assert.deepEqual(s.calls, ["back", "unloaded", "selected", "device"]);
});

test("duplicate clicks neither navigate twice nor overwrite the accepted selection", async () => {
  const s = setup();
  const first = s.navigation.navigate("/workspace/device/device", () => s.calls.push("first"));
  const second = s.navigation.navigate("/workspace/device/device", () => s.calls.push("second"));
  assert.equal(first, second);
  await Promise.resolve(); s.finish(); await first;
  assert.deepEqual(s.calls, ["back", "unloaded", "first"]);
});

test("a failed transition keeps selection and tab unchanged and permits retry", async () => {
  const s = setup();
  const first = s.navigation.navigate("/workspace/device/device?tab=device", () => s.calls.push("selected"));
  await Promise.resolve(); s.fail(); await assert.rejects(first);
  assert.deepEqual(s.calls, ["back"]);
  const retry = s.navigation.navigate("/workspace/device/device?tab=monitor");
  await Promise.resolve(); s.finish(); await retry;
  assert.deepEqual(s.calls, ["back", "back", "unloaded", "monitor"]);
});
