import assert from "node:assert/strict";
import test from "node:test";
import { installFakeBle } from "./helpers/ble-fixtures";
import {
  PairingPinRequiredError,
  connectBleDevice,
  connectBleForWifiOnboarding,
  disconnectBleDevice,
  provisionWifiOverBle,
} from "../miniprogram/transports/ble-transport";
import type { BleDevice } from "../miniprogram/services/types";

const ble = installFakeBle();
ble.addDevice("peripheral-1", "123456");

const device: BleDevice = {
  peripheralId: "peripheral-1",
  advertisedName: "TSYD-0001",
  lastConnected: false,
  trusted: false,
};

test("bluetooth pairing remembers the device in the bluetooth trusted store", async () => {
  const profile = await connectBleDevice(device, "一号设备", "123456");
  try {
    assert.equal(profile.transport, "bluetooth");
    const stored = ble.storedTrustedDevices();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].peripheralId, "peripheral-1");
    assert.equal(stored[0].pairingPin, "123456");
  } finally {
    await disconnectBleDevice(device.peripheralId);
  }
});

test("WiFi provisioning over BLE never writes the bluetooth trusted store", async () => {
  ble.seedStorage("tsyd-smartlink-trusted-devices-v2-encrypted", []);
  const profile = await connectBleForWifiOnboarding(device, "一号设备", "123456");
  try {
    const endpoint = await provisionWifiOverBle(profile.address, "office-wifi", "secret");
    assert.deepEqual(endpoint, { host: "192.168.1.50", port: 9000 });
    assert.deepEqual(ble.storedTrustedDevices(), []);
  } finally {
    await disconnectBleDevice(device.peripheralId);
  }
});

test("WiFi provisioning over BLE refuses to reuse a stored bluetooth PIN", async () => {
  ble.seedStorage("tsyd-smartlink-trusted-devices-v2-encrypted", [
    {
      peripheralId: "peripheral-1",
      advertisedName: "TSYD-0001",
      alias: "一号设备",
      lastConnectedAt: "2026-08-19T00:00:00.000Z",
      pairingPin: "123456",
    },
  ]);
  await assert.rejects(
    () => connectBleForWifiOnboarding({ ...device, trusted: true }, "一号设备", ""),
    (error: unknown) => error instanceof PairingPinRequiredError,
  );
});

test.after(() => ble.restore());
