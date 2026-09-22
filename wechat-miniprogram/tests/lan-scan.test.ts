import assert from "node:assert/strict";
import test from "node:test";
import { LanUnavailableError } from "../miniprogram/services/lan-discovery";
import { scanLanDevices } from "../miniprogram/services/lan-reconnect";

function stubWx(localAddress: unknown): void {
  (globalThis as unknown as { wx: unknown }).wx = {
    startWifi: async () => undefined,
    getConnectedWifi: async () => ({ wifi: { SSID: "Clinic", BSSID: "aa:bb" } }),
    getStorage: async () => {
      throw new Error("data not found");
    },
    setStorage: async () => undefined,
    getLocalIPAddress: (options: { success: (value: unknown) => void; fail: (error: unknown) => void }) => {
      if (localAddress instanceof Error) options.fail(localAddress);
      else options.success(localAddress);
    },
  };
}

test("a missing local address is reported instead of an instant empty result", async () => {
  stubWx(new Error("unavailable"));
  await assert.rejects(scanLanDevices(), (error: Error) => {
    assert.ok(error instanceof LanUnavailableError);
    assert.match(error.message, /无法获取当前网络信息/);
    return true;
  });

  stubWx({});
  await assert.rejects(scanLanDevices(), LanUnavailableError);
});

test("a subnet with no probeable hosts is reported as unsupported", async () => {
  // A /31 link has no usable host range at all.
  stubWx({ localip: "192.168.1.8", netmask: "255.255.255.254" });
  await assert.rejects(scanLanDevices(), (error: Error) => {
    assert.ok(error instanceof LanUnavailableError);
    assert.match(error.message, /不支持局域网设备发现/);
    return true;
  });
});
