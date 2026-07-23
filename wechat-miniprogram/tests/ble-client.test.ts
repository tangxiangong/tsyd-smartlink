import assert from "node:assert/strict";
import test from "node:test";

import { FrameType, encodeFrame } from "../miniprogram/services/ble-protocol.ts";

const targetDevice = {
  deviceId: "device-1",
  advertisedName: "MCC-CPR",
  alias: "MCC-CPR",
  rssi: -42,
  lastConnected: false,
};

test("closes BLE connection when service discovery fails after connecting", async () => {
  const calls: string[] = [];
  installWxMock({
    createBLEConnection: async () => {
      calls.push("create");
    },
    getBLEDeviceServices: async () => {
      throw new Error("no services");
    },
    closeBLEConnection: async ({ deviceId }: { deviceId: string }) => {
      calls.push(`close:${deviceId}`);
    },
  });

  const { connectBleDevice } = await import(`../miniprogram/services/ble-client.ts?case=discovery-cleanup-${Date.now()}`);

  await assert.rejects(() => connectBleDevice(targetDevice), /no services/);
  assert.deepEqual(calls, ["create", "close:device-1"]);
});

test("unregisters BLE listeners on disconnect after a successful session", async () => {
  let characteristicListener: ((res: { deviceId: string; characteristicId: string; value: ArrayBuffer }) => void) | null = null;
  let connectionListener: ((res: { deviceId: string; connected: boolean }) => void) | null = null;
  const calls: string[] = [];

  installWxMock({
    getBLEDeviceServices: async () => ({
      services: [{ uuid: "55535343-fe7d-4ae5-8fa9-9fafd205e455" }],
    }),
    getBLEDeviceCharacteristics: async () => ({
      characteristics: [
        {
          uuid: "49535343-8841-43f4-a8d4-ecbe34729bb3",
          properties: { notify: true, indicate: false, write: false, writeNoResponse: false },
        },
        {
          uuid: "49535343-1e4d-4bd9-ba61-23c647249616",
          properties: { notify: false, indicate: false, write: true, writeNoResponse: true },
        },
      ],
    }),
    onBLECharacteristicValueChange: (listener: typeof characteristicListener) => {
      calls.push("onCharacteristic");
      characteristicListener = listener;
    },
    offBLECharacteristicValueChange: (listener: typeof characteristicListener) => {
      calls.push(listener === characteristicListener ? "offCharacteristic" : "offCharacteristic:other");
    },
    onBLEConnectionStateChange: (listener: typeof connectionListener) => {
      calls.push("onConnection");
      connectionListener = listener;
    },
    offBLEConnectionStateChange: (listener: typeof connectionListener) => {
      calls.push(listener === connectionListener ? "offConnection" : "offConnection:other");
    },
    writeBLECharacteristicValue: async ({ value }: { value: ArrayBuffer }) => {
      const frame = Array.from(new Uint8Array(value));
      if (frame[3] === FrameType.Hello) {
        setTimeout(() => {
          characteristicListener?.({
            deviceId: "device-1",
            characteristicId: "49535343-8841-43f4-a8d4-ecbe34729bb3",
            value: toArrayBuffer(encodeFrame(FrameType.HelloAck, frame[4], [1, 2, 3, 4, 5])),
          });
        }, 0);
      } else if (frame[3] === FrameType.StartStream) {
        setTimeout(() => {
          characteristicListener?.({
            deviceId: "device-1",
            characteristicId: "49535343-8841-43f4-a8d4-ecbe34729bb3",
            value: toArrayBuffer(encodeFrame(FrameType.Ack, frame[4], [])),
          });
        }, 0);
      } else if (frame[3] === FrameType.GetStatus) {
        setTimeout(() => {
          characteristicListener?.({
            deviceId: "device-1",
            characteristicId: "49535343-8841-43f4-a8d4-ecbe34729bb3",
            value: toArrayBuffer(encodeFrame(FrameType.Status, frame[4], [0, 1, 0, 0, 0, 0, 82, 0, 0])),
          });
        }, 0);
      } else if (frame[3] === FrameType.LogDayRequest) {
        setTimeout(() => {
          characteristicListener?.({
            deviceId: "device-1",
            characteristicId: "49535343-8841-43f4-a8d4-ecbe34729bb3",
            value: toArrayBuffer(encodeFrame(FrameType.LogDay, frame[4], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
          });
        }, 0);
      }
    },
  });

  const moduleId = Date.now();
  const { connectBleDevice, disconnectBleDevice } = await import(`../miniprogram/services/ble-client.ts?case=listener-cleanup-${moduleId}`);
  await connectBleDevice(targetDevice);
  await disconnectBleDevice();

  assert.ok(calls.includes("offCharacteristic"));
  assert.ok(calls.includes("offConnection"));
});

test("rejects pending handshake immediately when the device disconnects", async () => {
  let connectionListener: ((res: { deviceId: string; connected: boolean }) => void) | null = null;
  installWxMock({
    getBLEDeviceServices: async () => ({
      services: [{ uuid: "55535343-fe7d-4ae5-8fa9-9fafd205e455" }],
    }),
    getBLEDeviceCharacteristics: async () => ({
      characteristics: [
        {
          uuid: "49535343-8841-43f4-a8d4-ecbe34729bb3",
          properties: { notify: true, indicate: false, write: false, writeNoResponse: false },
        },
        {
          uuid: "49535343-1e4d-4bd9-ba61-23c647249616",
          properties: { notify: false, indicate: false, write: true, writeNoResponse: true },
        },
      ],
    }),
    onBLEConnectionStateChange: (listener: typeof connectionListener) => {
      connectionListener = listener;
    },
    writeBLECharacteristicValue: async () => {
      setTimeout(() => {
        connectionListener?.({ deviceId: "device-1", connected: false });
      }, 0);
    },
  });

  const { connectBleDevice } = await import(`../miniprogram/services/ble-client.ts?case=disconnect-reject-${Date.now()}`);
  await assert.rejects(() => connectBleDevice(targetDevice), /蓝牙连接已断开/);
});

test("rejects pending handshake immediately when the device returns an error frame", async () => {
  let characteristicListener: ((res: { deviceId: string; characteristicId: string; value: ArrayBuffer }) => void) | null = null;
  installWxMock({
    getBLEDeviceServices: async () => ({
      services: [{ uuid: "55535343-fe7d-4ae5-8fa9-9fafd205e455" }],
    }),
    getBLEDeviceCharacteristics: async () => ({
      characteristics: [
        {
          uuid: "49535343-8841-43f4-a8d4-ecbe34729bb3",
          properties: { notify: true, indicate: false, write: false, writeNoResponse: false },
        },
        {
          uuid: "49535343-1e4d-4bd9-ba61-23c647249616",
          properties: { notify: false, indicate: false, write: true, writeNoResponse: true },
        },
      ],
    }),
    onBLECharacteristicValueChange: (listener: typeof characteristicListener) => {
      characteristicListener = listener;
    },
    writeBLECharacteristicValue: async ({ value }: { value: ArrayBuffer }) => {
      const frame = Array.from(new Uint8Array(value));
      if (frame[3] === FrameType.Hello) {
        setTimeout(() => {
          characteristicListener?.({
            deviceId: "device-1",
            characteristicId: "49535343-8841-43f4-a8d4-ecbe34729bb3",
            value: toArrayBuffer(encodeFrame(FrameType.Error, frame[4], [])),
          });
        }, 0);
      }
    },
  });

  const { connectBleDevice } = await import(`../miniprogram/services/ble-client.ts?case=error-frame-reject-${Date.now()}`);
  await assert.rejects(() => connectBleDevice(targetDevice), /设备返回蓝牙错误帧/);
});

function installWxMock(overrides: Record<string, unknown>) {
  const storage = new Map<string, unknown>();
  globalThis.wx = {
    openBluetoothAdapter: async () => undefined,
    stopBluetoothDevicesDiscovery: async () => undefined,
    createBLEConnection: async () => undefined,
    closeBLEConnection: async () => undefined,
    getBLEDeviceServices: async () => ({ services: [] }),
    getBLEDeviceCharacteristics: async () => ({ characteristics: [] }),
    notifyBLECharacteristicValueChange: async () => undefined,
    writeBLECharacteristicValue: async () => undefined,
    onBLECharacteristicValueChange: () => undefined,
    offBLECharacteristicValueChange: () => undefined,
    onBLEConnectionStateChange: () => undefined,
    offBLEConnectionStateChange: () => undefined,
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => {
      storage.set(key, value);
    },
    ...overrides,
  } as never;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
