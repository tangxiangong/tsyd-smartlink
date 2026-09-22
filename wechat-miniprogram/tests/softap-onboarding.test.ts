import assert from "node:assert/strict";
import test from "node:test";
import {
  FrameType,
  decodeFixtureFrame,
  encodeFixtureFrame,
  type SentFrame,
} from "./helpers/softap-fixtures";
import {
  cancelSoftApOnboarding,
  provisionWifiOverSoftAp,
} from "../miniprogram/transports/softap-onboarding";

/** A stand-in for the device's SoftAP control link, answering as the firmware does. */
class FakeSetupDevice {
  readonly sent: SentFrame[] = [];
  readonly sessionId = 0x1a2b3c4d;
  closed = false;
  authResult = 0;
  onSent: ((frame: SentFrame) => void) | null = null;
  private onConnectCb: (() => void) | null = null;
  private onMessageCb: ((result: { message: ArrayBuffer }) => void) | null = null;

  connect(): void {
    setTimeout(() => this.onConnectCb?.(), 0);
  }

  write(data: ArrayBuffer): void {
    const frame = decodeFixtureFrame(data);
    this.sent.push(frame);
    this.onSent?.(frame);
    const reply = this.replyTo(frame);
    if (reply) setTimeout(() => this.onMessageCb?.({ message: reply }), 0);
  }

  close(): void {
    this.closed = true;
  }
  onConnect(callback: () => void): void {
    this.onConnectCb = callback;
  }
  onMessage(callback: (result: { message: ArrayBuffer }) => void): void {
    this.onMessageCb = callback;
  }
  onError(): void {}
  onClose(): void {}

  private replyTo(frame: SentFrame): ArrayBuffer | null {
    if (frame.frameType === FrameType.AuthRequest) {
      return encodeFixtureFrame(FrameType.AuthResult, frame.seq, [this.authResult]);
    }
    if (frame.frameType === FrameType.SetupAuthBegin) {
      const payload = new Uint8Array(26);
      new DataView(payload.buffer).setUint32(0, this.sessionId, true);
      return encodeFixtureFrame(FrameType.SetupAuthChallenge, frame.seq, [...payload]);
    }
    if (
      frame.frameType === FrameType.WifiProvisionBegin ||
      frame.frameType === FrameType.WifiProvisionChunk ||
      frame.frameType === FrameType.WifiProvisionCommit
    ) {
      return encodeFixtureFrame(FrameType.Ack, frame.seq, []);
    }
    return null;
  }
}

const wifiJoins: Array<{ SSID: string; password: string; maunal?: boolean }> = [];

function stubWx(): void {
  wifiJoins.length = 0;
  (globalThis as unknown as { wx: unknown }).wx = {
    startWifi: async () => undefined,
    connectWifi: async (options: { SSID: string; password: string; maunal?: boolean }) => { wifiJoins.push(options); },
    getConnectedWifi: async () => ({ wifi: { SSID: "Clinic", BSSID: "aa:bb:cc:dd:ee:ff" } }),
    getDeviceInfo: () => ({ platform: "ios" }),
    // Without a local address the LAN sweep cannot run, which isolates the
    // control-link sequence these tests are about.
    getLocalIPAddress: (options: { fail: (error: unknown) => void }) => {
      options.fail(new Error("unavailable"));
    },
    getStorage: async () => {
      throw new Error("data not found");
    },
    setStorage: async () => undefined,
  };
}

const baseRequest = {
  setupSsid: "TS-3003E12345678-SETUP",
  setupPassword: "TSYD345678",
  pairingPin: "345678",
  targetSsid: "Clinic",
  targetPassword: "secret123",
  deviceDisplayName: "TS-3003E12345678",
  productSuffix: "12345678",
};

/** Runs provisioning to the point where the device would have to appear on the LAN. */
async function provision(device: FakeSetupDevice): Promise<Error | null> {
  stubWx();
  return provisionWifiOverSoftAp({
    ...baseRequest,
    transport: {
      createTcpSocket: () => device as never,
      createUdpSocket: () => {
        throw new Error("udp unavailable");
      },
    },
  }).then(
    () => null,
    (error: Error) => error,
  );
}

test("SoftAP provisioning drives the desktop frame sequence with a two-phase commit", async () => {
  const device = new FakeSetupDevice();
  await provision(device);

  assert.deepEqual(wifiJoins[0], {
    SSID: baseRequest.setupSsid,
    password: baseRequest.setupPassword,
    maunal: false,
  });

  assert.deepEqual(
    device.sent.map((frame) => frame.frameType),
    [
      FrameType.AuthRequest,
      FrameType.SetupAuthBegin,
      FrameType.WifiProvisionBegin,
      FrameType.WifiProvisionChunk,
      // Phase one arms the transaction and is acknowledged; phase two only fires it.
      FrameType.WifiProvisionCommit,
      FrameType.WifiProvisionCommit,
    ],
  );
  assert.equal(device.closed, true);
});

test("the PIN is sent as ASCII and credentials are chunked with their offset", async () => {
  const device = new FakeSetupDevice();
  await provision(device);

  const auth = device.sent.find((frame) => frame.frameType === FrameType.AuthRequest);
  assert.deepEqual(auth?.payload, [...Buffer.from("345678", "ascii")]);

  const begin = device.sent.find((frame) => frame.frameType === FrameType.WifiProvisionBegin);
  assert.deepEqual(begin?.payload, ["Clinic".length, "secret123".length]);

  const chunk = device.sent.find((frame) => frame.frameType === FrameType.WifiProvisionChunk);
  assert.deepEqual(chunk?.payload, [0, ...Buffer.from("Clinicsecret123", "utf8")]);
});

test("every request uses a distinct sequence number inside the device's valid range", async () => {
  const device = new FakeSetupDevice();
  await provision(device);

  const sequences = device.sent.map((frame) => frame.seq);
  assert.equal(new Set(sequences).size, sequences.length);
  assert.ok(sequences.every((seq) => seq >= 0x01 && seq <= 0x7f));
});

test("a rejected PIN aborts immediately instead of retrying the transaction", async () => {
  const device = new FakeSetupDevice();
  device.authResult = 1;

  const error = await provision(device);

  assert.match(error?.message ?? "", /PIN/);
  // Nothing beyond the rejected authentication may be attempted.
  assert.deepEqual(device.sent.map((frame) => frame.frameType), [FrameType.AuthRequest]);
});

test("a locked device is reported as a lockout rather than a wrong PIN", async () => {
  const device = new FakeSetupDevice();
  device.authResult = 2;

  const error = await provision(device);

  assert.match(error?.message ?? "", /30 秒/);
});

test("cancelling an armed SoftAP transaction sends a best-effort device cancel", async () => {
  const device = new FakeSetupDevice();
  let resolveArmed!: () => void;
  const armed = new Promise<void>((resolve) => {
    resolveArmed = resolve;
  });
  device.onSent = (frame) => {
    if (frame.frameType === FrameType.WifiProvisionBegin) resolveArmed();
  };

  const running = provision(device);
  await armed;
  cancelSoftApOnboarding();
  await running;

  assert.ok(
    device.sent.some((frame) => frame.frameType === FrameType.WifiOnboardingCancel),
  );
});

test("credential validation rejects bad inputs before any frame is written", async () => {
  stubWx();
  const device = new FakeSetupDevice();
  const transport = { createTcpSocket: () => device as never };

  await assert.rejects(
    provisionWifiOverSoftAp({ ...baseRequest, targetSsid: "x".repeat(21), transport }),
    /Wi-Fi 名称/,
  );
  await assert.rejects(
    provisionWifiOverSoftAp({ ...baseRequest, targetPassword: "bad\npassword", transport }),
    /Wi-Fi 密码/,
  );
  await assert.rejects(
    provisionWifiOverSoftAp({ ...baseRequest, pairingPin: "12345", transport }),
    /PIN/,
  );
  assert.deepEqual(device.sent, []);
});
