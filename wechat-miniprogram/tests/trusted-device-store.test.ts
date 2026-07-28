import assert from "node:assert/strict";
import test from "node:test";
import {
  deleteTrustedDevicePairingPin,
  loadTrustedDeviceCredentials,
  upsertTrustedDeviceCredential,
} from "../miniprogram/services/trusted-device-store";

test("trusted device PIN uses only WeChat asynchronous encrypted storage", async () => {
  const originalWx = Object.getOwnPropertyDescriptor(globalThis, "wx");
  const memory = new Map<string, unknown>();
  const getCalls: Array<{ key: string; encrypt?: boolean }> = [];
  const setCalls: Array<{ key: string; data: unknown; encrypt?: boolean }> = [];
  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    value: {
      async getStorage(options: { key: string; encrypt?: boolean }) {
        getCalls.push(options);
        if (!memory.has(options.key)) throw { errMsg: "getStorage:fail data not found" };
        return { data: memory.get(options.key), errMsg: "getStorage:ok" };
      },
      async setStorage(options: { key: string; data: unknown; encrypt?: boolean }) {
        setCalls.push(options);
        memory.set(options.key, options.data);
        return { errMsg: "setStorage:ok" };
      },
    },
  });

  try {
    assert.deepEqual(await loadTrustedDeviceCredentials(), []);
    await upsertTrustedDeviceCredential({
      peripheralId: "device-1",
      advertisedName: "TSYD-001",
      alias: "一号设备",
      lastConnectedAt: "2026-07-28T00:00:00.000Z",
      pairingPin: "123456",
    });
    assert.equal(getCalls.every((call) => call.encrypt === true), true);
    assert.equal(setCalls.every((call) => call.encrypt === true), true);
    assert.equal((await loadTrustedDeviceCredentials())[0]?.pairingPin, "123456");

    await Promise.all([
      upsertTrustedDeviceCredential({
        peripheralId: "device-2",
        advertisedName: "TSYD-002",
        alias: "二号设备",
        lastConnectedAt: "2026-07-28T00:01:00.000Z",
        pairingPin: "234567",
      }),
      upsertTrustedDeviceCredential({
        peripheralId: "device-3",
        advertisedName: "TSYD-003",
        alias: "三号设备",
        lastConnectedAt: "2026-07-28T00:02:00.000Z",
        pairingPin: "345678",
      }),
    ]);
    assert.deepEqual(
      (await loadTrustedDeviceCredentials()).map((record) => record.peripheralId).sort(),
      ["device-1", "device-2", "device-3"],
    );

    await deleteTrustedDevicePairingPin("device-1");
    assert.equal(
      (await loadTrustedDeviceCredentials())
        .find((record) => record.peripheralId === "device-1")
        ?.pairingPin,
      undefined,
    );
  } finally {
    if (originalWx) Object.defineProperty(globalThis, "wx", originalWx);
    else Reflect.deleteProperty(globalThis, "wx");
  }
});
