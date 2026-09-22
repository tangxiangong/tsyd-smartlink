import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSoftApDevices, scanSoftApDevices } from "../miniprogram/services/softap-discovery";

test("SoftAP discovery filters, deduplicates, and sorts device hotspots", () => {
  assert.deepEqual(normalizeSoftApDevices([
      { SSID: "Home", signalStrength: 90 },
      { SSID: "TSYD-12345678-SETUP", signalStrength: 95 },
      { SSID: "TS-3003E87654321-SETUP", signalStrength: 42 },
      { SSID: "TS-3003E12345678-SETUP", signalStrength: 20 },
      { SSID: "TS-3003E12345678-SETUP", signalStrength: 75 },
    ]), [
      {
        id: "TS-3003E12345678-SETUP",
        ssid: "TS-3003E12345678-SETUP",
        displayName: "TS-3003E12345678",
        productSuffix: "12345678",
        signalStrength: 75,
      },
      {
        id: "TS-3003E87654321-SETUP",
        ssid: "TS-3003E87654321-SETUP",
        displayName: "TS-3003E87654321",
        productSuffix: "87654321",
        signalStrength: 42,
      },
  ]);
});

test("SoftAP discovery keeps unnumbered products distinct by SSID", () => {
  assert.deepEqual(
    normalizeSoftApDevices([
      { SSID: "TS-5000X-SETUP", signalStrength: 30 },
      { SSID: "TS-6000Y-SETUP", signalStrength: 30 },
    ]).map((device) => device.id),
    ["TS-5000X-SETUP", "TS-6000Y-SETUP"],
  );
});


test("iOS discovery responds to system lists and returns devices without joining one", async () => {
  const runtime = globalThis as unknown as { wx: typeof wx };
  const original = runtime.wx;
  let hide = () => {};
  let show = () => {};
  let listener = (_value: { wifiList: Array<{ SSID: string; signalStrength: number }> }) => {};
  let acknowledgements = 0;
  let removed = 0;
  runtime.wx = {
    getDeviceInfo: () => ({ platform: "ios" }),
    startWifi: async () => {},
    onAppHide: (fn: typeof hide) => { hide = fn; },
    onAppShow: (fn: typeof show) => { show = fn; },
    offAppHide: () => { removed++; },
    offAppShow: () => { removed++; },
    onGetWifiList: (fn: typeof listener) => { listener = fn; },
    offGetWifiList: () => { removed++; },
    setWifiList: ({ wifiList }: { wifiList: unknown[] }) => {
      assert.deepEqual(wifiList, []);
      acknowledgements++;
    },
    getWifiList: () => {
      hide();
      listener({ wifiList: [] });
      listener({ wifiList: [{ SSID: "TS-5000X-SETUP", signalStrength: 0.8 }] });
      assert.equal(removed, 0);
      show();
    },
    connectWifi: () => { throw new Error("Selection must precede automatic connection"); },
  } as unknown as typeof wx;
  try {
    assert.equal((await scanSoftApDevices())[0]?.ssid, "TS-5000X-SETUP");
    assert.equal(acknowledgements, 2);
    assert.equal(removed, 3);
  } finally { runtime.wx = original; }
});
