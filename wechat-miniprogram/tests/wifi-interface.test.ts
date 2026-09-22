import assert from "node:assert/strict";
import test from "node:test";
import { scanTrustedPresence } from "../miniprogram/services/lan-reconnect";
import { currentWifiBssid, refreshWifiInterface } from "../miniprogram/services/wifi-interface";

const runtime = globalThis as unknown as { wx: typeof wx };

test("presence refreshes Android BSSID even for an unnumbered saved device", async () => {
  const original = runtime.wx;
  let bssid = "old-network";
  const bound: string[] = [];
  let reads = 0;
  runtime.wx = {
    getDeviceInfo: () => ({ platform: "android" }),
    startWifi: async () => {},
    getConnectedWifi: async () => { reads++; return { wifi: { BSSID: bssid } }; },
    getStorage: async () => ({ data: [{
      deviceId: "test", advertisedName: "test", alias: "test",
      endpoint: "192.168.1.150:18080", productNumber: null, profileId: 1,
      lastConnectedAt: "2026-09-22",
    }] }),
    createTCPSocket: () => {
      let connected = () => {};
      let error = (_error: { errMsg?: string }) => {};
      return {
        onConnect: (callback: () => void) => { connected = callback; },
        onError: (callback: typeof error) => { error = callback; },
        onMessage: () => {}, onClose: () => {}, close: () => {},
        connect: () => connected(),
        bindWifi: (options: { BSSID: string }) => bound.push(options.BSSID),
        write: () => error({ errMsg: "test end" }),
      };
    },
  } as unknown as typeof wx;
  try {
    await refreshWifiInterface();
    bssid = "new-network";
    reads = 0;
    await scanTrustedPresence();
    assert.equal(reads, 1);
    assert.deepEqual(bound, ["new-network"]);
  } finally { runtime.wx = original; }
});

test("iOS clears stale binding without entering Wi-Fi APIs", async () => {
  const original = runtime.wx;
  let starts = 0;
  runtime.wx = {
    getDeviceInfo: () => ({ platform: "ios" }),
    startWifi: () => { starts++; },
  } as unknown as typeof wx;
  try {
    await refreshWifiInterface();
    assert.equal(currentWifiBssid(), null);
    assert.equal(starts, 0);
  } finally { runtime.wx = original; }
});
