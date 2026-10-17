import assert from "node:assert/strict";
import test from "node:test";
import { installFakeBle } from "./helpers/ble-fixtures";
import {
  PairingPinRequiredError,
  connectBleDevice,
  connectBleForWifiOnboarding,
  disconnectBleDevice,
  getBleBattery,
  getBleStatus,
  getBleUsageTime,
  provisionWifiOverBle,
  startBleStream,
  stopBleStream,
} from "../miniprogram/transports/ble-transport";
import { createCprFrame, FrameType, type CprFrame } from "../miniprogram/protocol/cpr-protocol";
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

test("BLE battery, status and stream commands wait for complete usage snapshots", async () => {
  const requests: CprFrame[] = [];
  let token = 0;
  let firstPageStarted!: () => void;
  const firstPage = new Promise<void>((resolve) => { firstPageStarted = resolve; });
  ble.addDevice("usage-device", "123456", (frame) => {
    requests.push(frame);
    const answer = (type: FrameType, payload: ArrayLike<number>) => createCprFrame(type, frame.seq, payload);
    if (frame.frameType === FrameType.GetUsageTime) {
      const page = frame.payload[0];
      if (page === 0) token++;
      else assert.equal(frame.payload[1], token);
      const payload = new Uint8Array(28);
      payload.set([page, 1, 1, token]);
      payload[8] = token;
      firstPageStarted();
      return answer(FrameType.UsageTime, payload);
    }
    if (frame.frameType === FrameType.GetBattery) return answer(FrameType.Battery, [90, 1, 0, 16, 0, 32, 0]);
    if (frame.frameType === FrameType.GetStatus) return answer(FrameType.Status, [0, 0, 0, 0, 0, 0, 80, 0, 0, 0]);
    return undefined;
  });
  const profile = await connectBleDevice({ ...device, peripheralId: "usage-device" }, "使用时长测试", "123456");
  try {
    requests.length = 0;
    const first = getBleUsageTime(profile.address);
    // Start the other reads while page zero is still awaiting its BLE response.
    await Promise.race([firstPage, first]);
    const [firstUsage, secondUsage, battery, , status] = await Promise.all([
      first,
      getBleUsageTime(profile.address),
      getBleBattery(profile.address),
      startBleStream(profile.address),
      getBleStatus(profile.address),
      stopBleStream(profile.address),
    ]);
    assert.equal(firstUsage.totalSeconds, 1);
    assert.equal(secondUsage.totalSeconds, 2);
    assert.equal(battery.stateOfHealthPercent, 90);
    assert.equal(status?.batteryPercent, 80);
    assert.deepEqual(requests.map(frame => [frame.frameType, ...frame.payload]), [
      [FrameType.GetUsageTime, 0], [FrameType.GetUsageTime, 1, 1], [FrameType.GetUsageTime, 2, 1],
      [FrameType.GetUsageTime, 0], [FrameType.GetUsageTime, 1, 2], [FrameType.GetUsageTime, 2, 2],
      [FrameType.GetBattery], [FrameType.StartStream], [FrameType.GetStatus], [FrameType.StopStream],
    ]);
  } finally {
    await disconnectBleDevice(profile.address);
  }
});

test.after(() => ble.restore());
