import assert from "node:assert/strict";
import test from "node:test";
import {
  createLanProbeDiagnostics,
  isRouteFailure,
  lanGuidance,
  recordProbeError,
  withLanGuidance,
} from "../miniprogram/services/lan-permission";

const globals = globalThis as unknown as { wx?: unknown };

function withPlatform<T>(platform: string | undefined, run: () => T): T {
  const previous = globals.wx;
  globals.wx = {
    getDeviceInfo: () => (platform === undefined ? {} : { platform }),
  };
  try {
    return run();
  } finally {
    globals.wx = previous;
  }
}

test("routing failures are recognised across platform wordings", () => {
  assert.ok(isRouteFailure("connect fail: No route to host"));
  assert.ok(isRouteFailure("errCode:65 network is unreachable"));
  assert.ok(isRouteFailure("Permission denied"));
  assert.equal(isRouteFailure("connect timeout"), false);
  assert.equal(isRouteFailure("connection refused"), false);
  assert.equal(isRouteFailure(undefined), false);
});

test("diagnostics separate routing failures from ordinary silence", () => {
  const diagnostics = createLanProbeDiagnostics();
  recordProbeError(diagnostics, "connect timeout");
  recordProbeError(diagnostics, "no route to host");
  assert.deepEqual(diagnostics, { routeFailures: 1, errors: 2 });
  // A missing accumulator must never throw; callers may omit it.
  recordProbeError(undefined, "no route to host");
});

test("iOS gets the local network permission hint, strongest on a routing failure", () => {
  const blocked = createLanProbeDiagnostics();
  recordProbeError(blocked, "no route to host");

  withPlatform("ios", () => {
    assert.match(lanGuidance(blocked), /本地网络/);
    assert.match(lanGuidance(blocked), /路由拒绝/);
    // Silence alone is only advisory: it may simply be a device that is off.
    assert.match(lanGuidance(createLanProbeDiagnostics()), /本地网络/);
    assert.doesNotMatch(lanGuidance(createLanProbeDiagnostics()), /阻止了局域网访问/);
  });
});

test("Android guidance does not redirect users to iOS settings", () => {
  const diagnostics = createLanProbeDiagnostics();
  recordProbeError(diagnostics, "errCode:65 network is unreachable");
  withPlatform("android", () => {
    const message = lanGuidance(diagnostics);
    assert.match(message, /AP 隔离/);
    assert.doesNotMatch(message, /设置.*本地网络.*微信/);
  });
});
test("Android blames the network path, never the iOS permission", () => {
  const blocked = createLanProbeDiagnostics();
  recordProbeError(blocked, "no route to host");

  withPlatform("android", () => {
    assert.match(lanGuidance(blocked), /AP 隔离/);
    assert.doesNotMatch(lanGuidance(blocked), /本地网络/);
    // Nothing actionable to say when the sweep was merely quiet.
    assert.equal(lanGuidance(createLanProbeDiagnostics()), "");
  });
});


test("guidance is appended only when there is something to add", () => {
  withPlatform("android", () => {
    assert.equal(withLanGuidance("未找到设备。", createLanProbeDiagnostics()), "未找到设备。");
  });
  withPlatform("ios", () => {
    assert.match(withLanGuidance("未找到设备。", undefined), /^未找到设备。\n/);
  });
});

test("an unknown platform degrades to generic guidance", () => {
  withPlatform(undefined, () => {
    assert.equal(lanGuidance(createLanProbeDiagnostics()), "");
  });
});
