// Bun runs these transport tests; runtime app types do not depend on Bun.
const { expect, mock, test } = require("bun:test");
import { createDeviceFrame, encodeDeviceFrame, type DeviceFrame } from "../miniprogram/protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../miniprogram/protocol/wifi-envelope";
import { FrameType } from "../miniprogram/protocol/cpr-protocol";

class FakeSocket {
  requests: DeviceFrame[] = [];
  closed = false;
  connected = 0;
  onRequest: (frame: DeviceFrame) => void = () => undefined;
  private connectedCallback = () => {};
  private messageCallback = (_data: { message: ArrayBuffer }) => {};
  private closeCallback = () => {};
  private parser = new WifiEnvelopeParser();
  onConnect(callback: () => void) { this.connectedCallback = callback; }
  onMessage(callback: (data: { message: ArrayBuffer }) => void) { this.messageCallback = callback; }
  onError(_callback: (error: { errMsg?: string }) => void) {}
  onClose(callback: () => void) { this.closeCallback = callback; }
  connect() { this.connected += 1; this.connectedCallback(); }
  close() { this.closed = true; this.closeCallback(); }
  write(data: ArrayBuffer) {
    for (const frame of this.parser.push(data)) {
      if (frame instanceof Error) throw frame;
      this.requests.push(frame);
      this.onRequest(frame);
    }
  }
  receive(data: Uint8Array) { this.messageCallback({ message: Uint8Array.from(data).buffer }); }
}
let socket: FakeSocket;
mock.module("@tarojs/taro", () => ({ default: { createTCPSocket: () => socket } }));
const { connectWifiDevice, disconnectWifiDevice } = await import("../miniprogram/transports/wifi-transport");

for (const profileId of [2, 3]) {
  test(`profile ${profileId} survives lost Hello and split reply before authentication`, async () => {
    socket = new FakeSocket();
    const model = profileId === 3 ? "TS-1002CH" : "TS-1003AH";
    let hellos = 0;
    let tail = new Uint8Array();
    socket.onRequest = (frame) => {
      expect(frame.profileId).toBe(profileId);
      if (frame.opcode === FrameType.Hello) {
        hellos += 1;
        expect(frame.seq).toBe(1);
        if (hellos === 1) return; // firmware has not registered SocketSeed
        if (hellos === 2) {
          const payload = [1, 0, 0, model.length, 0, ...Array.from(model, (ch) => ch.charCodeAt(0))];
          const reply = encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(profileId, FrameType.HelloAck, frame.seq, payload)));
          tail = reply.slice(8);
          socket.receive(reply.slice(0, 8));
        } else socket.receive(tail);
      } else if (frame.opcode === FrameType.AuthRequest) {
        expect(hellos).toBe(3);
        expect(frame.seq).toBe(2);
        socket.receive(encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(profileId, FrameType.AuthResult, frame.seq, [0]))));
      } else throw new Error(`Unexpected opcode ${frame.opcode}`);
    };
    try {
      const connected = await connectWifiDevice("192.0.2.1", 18080, "000000", profileId);
      expect(connected.profileId).toBe(profileId);
      expect(connected.advertisedName).toBe(model);
      expect(socket.connected).toBe(1);
      expect(socket.requests.map((frame) => frame.opcode)).toEqual([1, 1, 1, FrameType.AuthRequest]);
    } finally {
      await disconnectWifiDevice("192.0.2.1:18080");
    }
    expect(socket.closed).toBe(true);
  });
}

test("Hello timeout is bounded and closes the failed socket without authenticating", async () => {
  socket = new FakeSocket();
  await expect(connectWifiDevice("192.0.2.2", 18080, "000000", 3)).rejects.toThrow("等待 Wi-Fi 响应超时");
  expect(socket.requests.map((frame) => frame.opcode)).toEqual([1, 1, 1]);
  expect(socket.closed).toBe(true);
});

test("peer close is not retried as a Hello timeout", async () => {
  socket = new FakeSocket();
  socket.onRequest = () => socket.close();
  await expect(connectWifiDevice("192.0.2.3", 18080, "000000", 3)).rejects.toThrow();
  expect(socket.requests).toHaveLength(1);
  expect(socket.closed).toBe(true);
});
