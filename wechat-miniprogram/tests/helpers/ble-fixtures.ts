import {
  CprFrameStreamDecoder,
  FrameType,
  createCprFrame,
  encodeCprFrame,
  type CprFrame,
} from "../../miniprogram/protocol/cpr-protocol";

const SERVICE_UUID = "55535343-FE7D-4AE5-8FA9-9FAFD205E455";
const TX_UUID = "49535343-8841-43F4-A8D4-ECBE34729BB3";
const RX_UUID = "49535343-1E4D-4BD9-BA61-23C647249616";

export const BLE_TEST_ENDPOINT = { host: "192.168.1.50", port: 9000 };

type BleRequestHandler = (frame: CprFrame) => CprFrame | undefined;

/** Answers the transparent-transport link exactly as the firmware does. */
class FakeBlePeripheral {
  readonly decoder = new CprFrameStreamDecoder();

  constructor(
    readonly deviceId: string,
    readonly pairingPin: string,
    private readonly emit: (frame: CprFrame) => void,
    private readonly onRequest?: BleRequestHandler,
  ) {}

  write(chunk: ArrayBuffer): void {
    for (const decoded of this.decoder.push(chunk)) {
      if (decoded instanceof Error) throw decoded;
      const reply = this.onRequest?.(decoded) ?? this.replyTo(decoded);
      if (reply) setTimeout(() => this.emit(reply), 0);
    }
  }

  private replyTo(frame: CprFrame): CprFrame | null {
    const answer = (frameType: FrameType, payload: ArrayLike<number> = []) =>
      createCprFrame(frameType, frame.seq, payload);
    switch (frame.frameType) {
      case FrameType.AuthRequest: {
        const offered = String.fromCharCode(...frame.payload);
        return answer(FrameType.AuthResult, [offered === this.pairingPin ? 0 : 1]);
      }
      case FrameType.Hello:
        // firmware 1.2.3, product number "AB01".
        return answer(FrameType.HelloAck, [1, 2, 3, 4, 0, 0x41, 0x42, 0x30, 0x31]);
      case FrameType.WifiProvisionBegin:
      case FrameType.WifiProvisionChunk:
        return answer(FrameType.Ack);
      case FrameType.WifiProvisionCommit:
        return answer(FrameType.WifiProvisionResult, [0, 0, 0, 192, 168, 1, 50, 0x28, 0x23]);
      case FrameType.StartStream:
      case FrameType.StopStream:
        return answer(FrameType.Ack);
      default:
        return null;
    }
  }
}

export interface FakeBleEnvironment {
  /** Adds a peripheral the transport can connect to. */
  addDevice(deviceId: string, pairingPin: string, onRequest?: BleRequestHandler): void;
  /** Contents of the encrypted trusted-device storage key, as stored. */
  storedTrustedDevices(): Array<Record<string, unknown>>;
  seedStorage(key: string, data: unknown): void;
  restore(): void;
}

/**
 * Installs a `wx` double covering the BLE and encrypted-storage surface the
 * transport uses. The transport installs its global listeners once per module
 * instance, so one environment must serve a whole test file.
 */
export function installFakeBle(): FakeBleEnvironment {
  const original = Object.getOwnPropertyDescriptor(globalThis, "wx");
  const storage = new Map<string, unknown>();
  const peripherals = new Map<string, FakeBlePeripheral>();
  let onValueChange: ((event: {
    deviceId: string;
    serviceId: string;
    characteristicId: string;
    value: ArrayBuffer;
  }) => void) | null = null;

  const notify = (deviceId: string, frame: CprFrame): void => {
    onValueChange?.({
      deviceId,
      serviceId: SERVICE_UUID,
      characteristicId: TX_UUID,
      value: Uint8Array.from(encodeCprFrame(frame)).buffer as ArrayBuffer,
    });
  };

  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    value: {
      async openBluetoothAdapter() {
        return {};
      },
      async setBLEMTU() {
        return {};
      },
      async createBLEConnection({ deviceId }: { deviceId: string }) {
        if (!peripherals.has(deviceId)) throw { errMsg: "createBLEConnection:fail no device" };
        return {};
      },
      async closeBLEConnection() {
        return {};
      },
      async getBLEDeviceServices() {
        return { services: [{ uuid: SERVICE_UUID, isPrimary: true }] };
      },
      async getBLEDeviceCharacteristics() {
        return {
          characteristics: [
            { uuid: TX_UUID, properties: { notify: true, indicate: false, read: false, write: false, writeNoResponse: false, writeDefault: false } },
            { uuid: RX_UUID, properties: { notify: false, indicate: false, read: false, write: true, writeNoResponse: false, writeDefault: true } },
          ],
        };
      },
      async notifyBLECharacteristicValueChange() {
        return {};
      },
      onBLECharacteristicValueChange(callback: typeof onValueChange) {
        onValueChange = callback;
      },
      onBLEConnectionStateChange() {},
      async writeBLECharacteristicValue({ deviceId, value }: { deviceId: string; value: ArrayBuffer }) {
        peripherals.get(deviceId)?.write(value);
        return {};
      },
      async getStorage({ key }: { key: string }) {
        if (!storage.has(key)) throw { errMsg: "getStorage:fail data not found" };
        return { data: storage.get(key), errMsg: "getStorage:ok" };
      },
      async setStorage({ key, data }: { key: string; data: unknown }) {
        storage.set(key, data);
        return { errMsg: "setStorage:ok" };
      },
    },
  });

  return {
    addDevice(deviceId, pairingPin, onRequest) {
      peripherals.set(
        deviceId,
        new FakeBlePeripheral(deviceId, pairingPin, (frame) => notify(deviceId, frame), onRequest),
      );
    },
    storedTrustedDevices() {
      const records = storage.get("tsyd-smartlink-trusted-devices-v2-encrypted");
      return Array.isArray(records) ? (records as Array<Record<string, unknown>>) : [];
    },
    seedStorage(key, data) {
      storage.set(key, data);
    },
    restore() {
      if (original) Object.defineProperty(globalThis, "wx", original);
      else Reflect.deleteProperty(globalThis, "wx");
    },
  };
}
