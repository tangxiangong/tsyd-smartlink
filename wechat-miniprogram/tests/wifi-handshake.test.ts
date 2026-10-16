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
  private errorCallbacks: Array<(error: { errMsg?: string }) => void> = [];
  private parser = new WifiEnvelopeParser();
  onConnect(callback: () => void) { this.connectedCallback = callback; }
  onMessage(callback: (data: { message: ArrayBuffer }) => void) { this.messageCallback = callback; }
  onError(callback: (error: { errMsg?: string }) => void) { this.errorCallbacks.push(callback); }
  fail() { this.errorCallbacks.forEach(callback => callback({ errMsg: "Broken pipe" })); }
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
const { connectWifiDevice, disconnectWifiDevice, getWifiUsageTime, startWifiStream } = await import("../miniprogram/transports/wifi-transport");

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


test("concurrent usage reads keep each three-page snapshot together", async () => {
  socket = new FakeSocket();
  let token = 0;
  const pages: number[] = [];
  socket.onRequest = (frame) => {
    const respond = (opcode: number, payload: number[]) => socket.receive(
      encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))),
    );
    if (frame.opcode === FrameType.Hello) {
      respond(FrameType.HelloAck, [1, 0, 0, 4, 0, 65, 66, 48, 49]);
    } else if (frame.opcode === FrameType.AuthRequest) {
      respond(FrameType.AuthResult, [0]);
    } else if (frame.opcode === FrameType.StartStream) {
      expect(pages).toEqual([0, 1, 2, 0, 1, 2]);
      respond(FrameType.Ack, []);
    } else if (frame.opcode === FrameType.GetUsageTime) {
      const page = frame.payload[0];
      pages.push(page);
      if (page === 0) token += 1;
      else expect(frame.payload[1]).toBe(token);
      const payload = new Array<number>(28).fill(0);
      payload[0] = page;
      payload[1] = 1;
      payload[2] = 1;
      payload[3] = token;
      payload[8] = token;
      // Defer replies so concurrent callers have time to overlap.
      setTimeout(() => respond(FrameType.UsageTime, payload), 0);
    }
  };
  try {
    await connectWifiDevice("192.0.2.4", 18080, "000000", 1);
    const result = await Promise.all([
      getWifiUsageTime("192.0.2.4:18080"),
      getWifiUsageTime("192.0.2.4:18080"),
      startWifiStream("192.0.2.4:18080"),
    ]);
    expect(pages).toEqual([0, 1, 2, 0, 1, 2]);
    expect(result.slice(0, 2).map(value => value!.totalSeconds)).toEqual([1, 2]);
  } finally {
    await disconnectWifiDevice("192.0.2.4:18080");
  }
});

for (const failure of ["write", "socket-error"] as const) {
  test(`${failure} closes the session and rejects pending reads without waiting for EOF`, async () => {
    socket = new FakeSocket();
    socket.onRequest = frame => {
      const reply = (opcode: number, payload: number[]) => socket.receive(
        encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))),
      );
      if (frame.opcode === FrameType.Hello) reply(FrameType.HelloAck, [1, 0, 0, 4, 0, 65, 66, 48, 49]);
      else if (frame.opcode === FrameType.AuthRequest) reply(FrameType.AuthResult, [0]);
      else if (failure === "write") throw new Error("Broken pipe");
      else queueMicrotask(() => socket.fail());
    };
    await connectWifiDevice("192.0.2.5", 18080, "000000", 1);
    await expect(getWifiUsageTime("192.0.2.5:18080")).rejects.toThrow();
    expect(socket.closed).toBe(true);
    const writes = socket.requests.length;
    await expect(startWifiStream("192.0.2.5:18080")).rejects.toThrow("会话不存在");
    expect(socket.requests).toHaveLength(writes);
  });
}


test("late frames and errors from a replaced socket cannot affect the new session", async () => {
  const { subscribeTransportEvents } = await import("../miniprogram/transports/transport-events");
  const events: unknown[] = [];
  const unsubscribe = subscribeTransportEvents(event => events.push(event));
  const endpoint = "192.0.2.6:18080";
  function readySocket() {
    const peer = new FakeSocket();
    peer.onRequest = frame => {
      let opcode: number;
      let payload: number[];
      if (frame.opcode === FrameType.Hello) {
        opcode = FrameType.HelloAck; payload = [1, 0, 0, 4, 0, 65, 66, 48, 49];
      } else if (frame.opcode === FrameType.AuthRequest) {
        opcode = FrameType.AuthResult; payload = [0];
      } else {
        opcode = FrameType.Ack; payload = [];
      }
      peer.receive(encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))));
    };
    return peer;
  }
  try {
    socket = readySocket();
    const old = socket;
    await connectWifiDevice("192.0.2.6", 18080, "000000", 1);
    socket = readySocket();
    await connectWifiDevice("192.0.2.6", 18080, "000000", 1);
    events.length = 0;
    const status = encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(
      1, FrameType.Status, 128, [1, 4, 42, 0, 0, 0, 82, 0, 0, 1],
    )));
    old.receive(status);
    old.fail();
    old.close();
    expect(events).toEqual([]);
    expect(socket.closed).toBe(false);
    socket.receive(status);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "status", payload: { sessionId: `wifi:${endpoint}` } });
    await startWifiStream(endpoint);
  } finally {
    unsubscribe();
    await disconnectWifiDevice(endpoint);
  }
});
