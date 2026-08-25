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
import { isExplicitBleInvalidPin } from "../miniprogram/services/connection-recovery";
import type { BleDevice } from "../miniprogram/services/types";

const ble = installFakeBle();
ble.addDevice("peripheral-1", "123456");

const device: BleDevice = {
  peripheralId: "peripheral-1",
  advertisedName: "TSYD-0001",
  lastConnected: false,
  trusted: false,
};

test("bluetooth pairing remembers the device only after explicit consent", async () => {
  const profile = await connectBleDevice(device, "一号设备", "123456", true);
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

test("bluetooth pairing without trust does not save the PIN", async () => {
  ble.seedStorage("tsyd-smartlink-trusted-devices-v2-encrypted", []);
  const profile = await connectBleDevice(device, "临时连接", "123456", false);
  try {
    assert.equal(profile.transport, "bluetooth");
    assert.deepEqual(ble.storedTrustedDevices(), []);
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

test("only an explicit wrong BLE PIN invalidates stored trust", () => {
  assert.equal(isExplicitBleInvalidPin(new Error("蓝牙配对码错误")), true);
  assert.equal(isExplicitBleInvalidPin(new Error("蓝牙配对失败次数过多，请 30 秒后重试")), false);
  assert.equal(isExplicitBleInvalidPin(new Error("等待蓝牙响应超时")), false);
});

test.after(() => ble.restore());
