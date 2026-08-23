import assert from "node:assert/strict";
import test from "node:test";
import {
  coalesceTrustedWifiDevices,
  loadTrustedWifiDevices,
  upsertTrustedWifiDevice,
  type TrustedWifiDevice,
} from "../miniprogram/services/trusted-wifi-store";

function record(
  deviceId: string,
  advertisedName: string,
  alias: string,
  lastConnectedAt: string,
  profileId: number | null = null,
): TrustedWifiDevice {
  return {
    deviceId,
    advertisedName,
    alias,
    endpoint: "172.20.10.3:18080",
    productNumber: null,
    profileId,
    lastConnectedAt,
    pairingPin: "123456",
  };
}

test("legacy endpoint identities coalesce without losing presentation metadata", () => {
  const devices = coalesceTrustedWifiDevices([
    record(
      "172.20.10.3:18080",
      "172.20.10.3:18080",
      "172.20.10.3:18080",
      "2026-08-23T08:00:00.000Z",
    ),
    record(
      "TS-3003E",
      "TS-3003E",
      "训练室",
      "2026-08-23T07:00:00.000Z",
      1,
    ),
  ]);

  assert.equal(devices.length, 1);
  assert.deepEqual(devices[0], {
    ...record(
      "172.20.10.3:18080",
      "TS-3003E",
      "训练室",
      "2026-08-23T08:00:00.000Z",
      1,
    ),
  });
});

test("coalescing keeps the newest encrypted PIN", () => {
  const newest = {
    ...record(
      "172.20.10.3:18080",
      "TS-3003E",
      "训练室",
      "2026-08-23T09:00:00.000Z",
      1,
    ),
    pairingPin: "654321",
  };
  const stale = {
    ...record(
      "TS-3003E",
      "TS-3003E",
      "训练室",
      "2026-08-23T08:00:00.000Z",
      1,
    ),
    pairingPin: "123456",
  };

  assert.equal(coalesceTrustedWifiDevices([newest, stale])[0]?.pairingPin, "654321");
});

test("unnumbered devices at different endpoints never coalesce by model name", () => {
  const first = record("TS-3003E", "TS-3003E", "训练室", "2026-08-23T09:00:00.000Z", 1);
  const second = {
    ...record("TS-3003E", "TS-3003E", "急救室", "2026-08-23T10:00:00.000Z", 1),
    endpoint: "172.20.10.4:18080",
  };

  assert.equal(coalesceTrustedWifiDevices([first, second]).length, 2);
});

test("WiFi trust remains in asynchronous encrypted storage and persists profile metadata", async () => {
  const originalWx = Object.getOwnPropertyDescriptor(globalThis, "wx");
  const memory = new Map<string, unknown>();
  const calls: Array<{ encrypt?: boolean }> = [];
  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    value: {
      async getStorage(options: { key: string; encrypt?: boolean }) {
        calls.push(options);
        if (!memory.has(options.key)) throw { errMsg: "getStorage:fail data not found" };
        return { data: memory.get(options.key), errMsg: "getStorage:ok" };
      },
      async setStorage(options: { key: string; data: unknown; encrypt?: boolean }) {
        calls.push(options);
        memory.set(options.key, options.data);
        return { errMsg: "setStorage:ok" };
      },
    },
  });

  try {
    await upsertTrustedWifiDevice({
      ...record("172.20.10.3:18080", "TS-3003E", "训练室", "2026-08-23T09:00:00.000Z", 1),
      pairingPin: "123456",
    });
    const loaded = await loadTrustedWifiDevices();
    assert.equal(loaded[0]?.profileId, 1);
    assert.equal(calls.every((call) => call.encrypt === true), true);
  } finally {
    if (originalWx) Object.defineProperty(globalThis, "wx", originalWx);
    else Reflect.deleteProperty(globalThis, "wx");
  }
});
