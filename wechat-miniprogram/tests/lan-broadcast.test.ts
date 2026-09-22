import assert from "node:assert/strict";
import test from "node:test";
import { loadLocalAddress, resolveBroadcastAddresses } from "../miniprogram/services/lan-broadcast";

test("broadcast targets prefer the directed address for the reported netmask", () => {
  assert.deepEqual(resolveBroadcastAddresses("192.168.1.8", "255.255.255.0"), [
    "192.168.1.255",
    "255.255.255.255",
  ]);
  assert.deepEqual(resolveBroadcastAddresses("10.0.4.17", "255.255.252.0"), [
    "10.0.7.255",
    "255.255.255.255",
  ]);
});

test("broadcast targets assume a /24 when the base library omits the netmask", () => {
  assert.deepEqual(resolveBroadcastAddresses("192.168.31.42"), [
    "192.168.31.255",
    "255.255.255.255",
  ]);
});

test("broadcast targets fall back to the limited broadcast for unusable interfaces", () => {
  // Link-local, /31 and /32 subnets carry no usable directed broadcast.
  assert.deepEqual(resolveBroadcastAddresses("169.254.7.3", "255.255.0.0"), ["255.255.255.255"]);
  assert.deepEqual(resolveBroadcastAddresses("192.168.1.8", "255.255.255.255"), [
    "255.255.255.255",
  ]);
  assert.deepEqual(resolveBroadcastAddresses("192.168.1.8", "255.255.255.254"), [
    "255.255.255.255",
  ]);
  assert.deepEqual(resolveBroadcastAddresses("", "255.255.255.0"), ["255.255.255.255"]);
  assert.deepEqual(resolveBroadcastAddresses("192.168.1", "255.255.255.0"), ["255.255.255.255"]);
  assert.deepEqual(resolveBroadcastAddresses("192.168.1.8", "255.0.255.0"), [
    "255.255.255.255",
  ]);
});


test("local address waits for the callback-only WeChat API", async () => {
  const runtime = globalThis as unknown as { wx: typeof wx };
  const original = runtime.wx;
  let deliver = (_result: { localip: string; netmask: string }) => {};
  runtime.wx = { getLocalIPAddress: (options: { success: typeof deliver }) => {
    deliver = options.success;
    return undefined;
  } } as unknown as typeof wx;
  try {
    let finished = false;
    const pending = loadLocalAddress().then((value) => { finished = true; return value; });
    await Promise.resolve();
    assert.equal(finished, false);
    deliver({ localip: "192.168.1.8", netmask: "255.255.255.0" });
    assert.deepEqual(await pending, { localip: "192.168.1.8", netmask: "255.255.255.0" });
  } finally { runtime.wx = original; }
});
