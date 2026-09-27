import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mobilePlatform, navigationMetrics } from "../miniprogram/components/app-chrome/mobile-platform";

describe("mobile platform chrome", () => {
  test("identifies physical platforms and DevTools system hints", () => {
    assert.equal(mobilePlatform("ios"), "ios");
    assert.equal(mobilePlatform("android"), "android");
    assert.equal(mobilePlatform("devtools", "iOS 18"), "ios");
    assert.equal(mobilePlatform("devtools", "Android 15"), "android");
    assert.equal(mobilePlatform("devtools"), "other");
  });
  test("reserves the real capsule and status bar without double safe-area padding", () => {
    assert.deepEqual(navigationMetrics("ios", 393, 59, { top: 63, bottom: 95, left: 296, width: 87, height: 32 }), { statusBarHeight: 59, navigationHeight: 44, capsuleInset: 109 });
    assert.equal(navigationMetrics("android", 393, 24, { top: 32, bottom: 64, left: 296, width: 87, height: 32 }).navigationHeight, 56);
  });
  test("handles missing or zero-sized capsule data", () => {
    assert.equal(navigationMetrics("ios", 375, 20).navigationHeight, 44);
    assert.deepEqual(navigationMetrics("android", 360, 24, { top: 0, bottom: 0, left: 0, width: 0, height: 0 }), { statusBarHeight: 24, navigationHeight: 56, capsuleInset: 100 });
  });
});
