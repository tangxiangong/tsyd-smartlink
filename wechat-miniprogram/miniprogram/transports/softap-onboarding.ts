import Taro from "@tarojs/taro";
import {
  CPR_PROFILE_ID,
  FrameType,
  createCprFrame,
  createWifiOnboardingCancel,
  createWifiProvisionAck,
  decodeSetupAuthChallenge,
  decodeWifiProvisionResult,
  type CprFrame,
  type FrameType as FrameTypeValue,
  type WifiProvisionEndpoint,
} from "../protocol/cpr-protocol";
import {
  createDeviceFrame,
  encodeDeviceFrame,
  type DeviceFrame,
} from "../protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../protocol/wifi-envelope";
import { takeWifiRequestSequence } from "./wifi-request-sequence";

interface TcpSocket {
  connect(options: { address: string; port: number; timeout?: number }): void;
  write(data: ArrayBuffer): void;
  close(): void;
  onConnect(callback: () => void): void;
  onMessage(callback: (message: ArrayBuffer) => void): void;
  onError(callback: (error: { errMsg?: string }) => void): void;
  onClose(callback: () => void): void;
}

interface PendingResponse {
  seq: number;
  expected: readonly FrameTypeValue[];
  resolve: (frame: CprFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SetupSession {
  socket: TcpSocket;
  parser: WifiEnvelopeParser;
  pending: PendingResponse | null;
  sequence: number;
  connected: boolean;
}

export type SoftApOnboardingPhase =
  | "joiningSetupNetwork"
  | "contactingDevice"
  | "sendingCredentials"
  | "waitingForDeviceNetwork";

const SETUP_HOST = "192.168.240.1";
const SETUP_PORT = 18_080;
const TCP_CONNECT_TIMEOUT_MS = 15_000;
const RESPONSE_TIMEOUT_MS = 3_000;
const PROVISION_TIMEOUT_MS = 40_000;
const CREDENTIAL_CHUNK_LENGTH = 27;

let activeRun: { generation: number; session: SetupSession | null; sessionId: number | null } | null = null;
let nextGeneration = 1;

export async function provisionWifiOverSoftAp(
  setupSsid: string,
  setupPassword: string,
  targetSsid: string,
  targetPassword: string,
  onPhase?: (phase: SoftApOnboardingPhase) => void,
): Promise<WifiProvisionEndpoint> {
  validateCredentials(targetSsid, targetPassword);
  cancelSoftApOnboarding();
  const generation = nextGeneration++;
  activeRun = { generation, session: null, sessionId: null };
  try {
    onPhase?.("joiningSetupNetwork");
    await wx.startWifi();
    await wx.connectWifi({ SSID: setupSsid, password: setupPassword });
    ensureCurrent(generation);

    onPhase?.("contactingDevice");
    const session = await connectSetupSession(generation);
    ensureCurrent(generation);
    activeRun.session = session;

    const challenge = await request(
      session,
      generation,
      FrameType.SetupAuthBegin,
      [],
      [FrameType.SetupAuthChallenge],
      RESPONSE_TIMEOUT_MS,
    );
    const { sessionId } = decodeSetupAuthChallenge(challenge.payload);
    activeRun.sessionId = sessionId;

    onPhase?.("sendingCredentials");
    const ssidBytes = encodeUtf8(targetSsid);
    const passwordBytes = encodeUtf8(targetPassword);
    await request(
      session,
      generation,
      FrameType.WifiProvisionBegin,
      [ssidBytes.length, passwordBytes.length],
      [FrameType.Ack],
      RESPONSE_TIMEOUT_MS,
    );
    const credentials = concat(ssidBytes, passwordBytes);
    for (let offset = 0; offset < credentials.length; offset += CREDENTIAL_CHUNK_LENGTH) {
      const chunk = credentials.slice(offset, offset + CREDENTIAL_CHUNK_LENGTH);
      const payload = new Uint8Array(chunk.length + 1);
      payload[0] = offset;
      payload.set(chunk, 1);
      await request(
        session,
        generation,
        FrameType.WifiProvisionChunk,
        payload,
        [FrameType.Ack],
        RESPONSE_TIMEOUT_MS,
      );
    }

    onPhase?.("waitingForDeviceNetwork");
    const result = await request(
      session,
      generation,
      FrameType.WifiProvisionCommit,
      [],
      [FrameType.WifiProvisionResult],
      PROVISION_TIMEOUT_MS,
    );
    const endpoint = decodeWifiProvisionResult(result.payload);
    writeFrame(session, createWifiProvisionAck(result.seq, sessionId));
    return endpoint;
  } catch (error) {
    if (!isCurrent(generation)) throw new Error("已取消本次配网");
    const current = activeRun;
    if (current?.generation === generation && current.session && current.sessionId) {
      try {
        writeFrame(
          current.session,
          createWifiOnboardingCancel(takeSequence(current.session), current.sessionId),
        );
      } catch {
        // The setup link may already be gone after the device joins the target network.
      }
    }
    throw readableError(error);
  } finally {
    const current = activeRun;
    if (current?.generation === generation) {
      current.session?.socket.close();
      activeRun = null;
    }
  }
}

export function cancelSoftApOnboarding(): void {
  const current = activeRun;
  activeRun = null;
  if (!current) return;
  current.session?.socket.close();
}

async function connectSetupSession(generation: number): Promise<SetupSession> {
  const deadline = Date.now() + TCP_CONNECT_TIMEOUT_MS;
  let lastError: Error | null = null;
  while (Date.now() < deadline) {
    ensureCurrent(generation);
    try {
      const session = await openSetupSocket(generation);
      if (!isCurrent(generation)) {
        session.socket.close();
        ensureCurrent(generation);
      }
      return session;
    } catch (error) {
      lastError = readableError(error);
      await delay(250);
    }
  }
  throw lastError ?? new Error("无法连接设备临时热点服务");
}

function openSetupSocket(generation: number): Promise<SetupSession> {
  return new Promise((resolve, reject) => {
    const socket = (Taro as unknown as { createTCPSocket(): TcpSocket }).createTCPSocket();
    const session: SetupSession = {
      socket,
      parser: new WifiEnvelopeParser(),
      pending: null,
      sequence: 1,
      connected: false,
    };
    let settled = false;
    const timer = setTimeout(() => finish(new Error("连接设备临时热点超时")), 3_500);
    const finish = (result?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result) {
        socket.close();
        reject(result);
      } else {
        bindSession(session, generation);
        resolve(session);
      }
    };
    socket.onConnect(() => {
      session.connected = true;
      finish();
    });
    socket.onError((error) => finish(new Error(error.errMsg ?? "临时热点 TCP 连接失败")));
    socket.connect({ address: SETUP_HOST, port: SETUP_PORT, timeout: 3_000 });
  });
}

function bindSession(session: SetupSession, generation: number): void {
  session.socket.onMessage((message) => {
    if (!isCurrent(generation)) return;
    for (const decoded of session.parser.push(message)) {
      if (decoded instanceof Error) {
        settle(session, decoded);
        continue;
      }
      dispatch(session, decoded);
    }
  });
  session.socket.onError(() => settle(session, new Error("设备临时热点通信中断")));
  session.socket.onClose(() => {
    session.connected = false;
    settle(session, new Error("设备临时热点已断开"));
  });
}

function dispatch(session: SetupSession, generic: DeviceFrame): void {
  if (generic.profileId !== CPR_PROFILE_ID || !session.pending) return;
  const frame = createCprFrame(generic.opcode as FrameTypeValue, generic.seq, generic.payload);
  if (frame.seq !== session.pending.seq) return;
  if (frame.frameType === FrameType.Error || frame.frameType === FrameType.Nack) {
    settle(session, new Error("设备拒绝了配网请求"));
  } else if (session.pending.expected.includes(frame.frameType)) {
    settle(session, frame);
  }
}

async function request(
  session: SetupSession,
  generation: number,
  frameType: FrameTypeValue,
  payload: ArrayLike<number>,
  expected: readonly FrameTypeValue[],
  timeoutMs: number,
): Promise<CprFrame> {
  ensureCurrent(generation);
  if (session.pending) throw new Error("已有配网请求正在等待设备响应");
  const seq = takeSequence(session);
  const response = new Promise<CprFrame>((resolve, reject) => {
    const pending: PendingResponse = {
      seq,
      expected,
      resolve,
      reject,
      timer: setTimeout(() => settle(session, new Error("等待设备配网响应超时")), timeoutMs),
    };
    session.pending = pending;
  });
  try {
    writeFrame(session, createCprFrame(frameType, seq, payload));
  } catch (error) {
    settle(session, readableError(error));
  }
  return response;
}

function writeFrame(session: SetupSession, frame: CprFrame): void {
  if (!session.connected) throw new Error("设备临时热点未连接");
  const raw = encodeDeviceFrame(
    createDeviceFrame(CPR_PROFILE_ID, frame.frameType, frame.seq, frame.payload),
  );
  const encoded = Uint8Array.from(encodeWifiEnvelope(raw));
  session.socket.write(encoded.buffer);
}

function settle(session: SetupSession, result: CprFrame | Error): void {
  const pending = session.pending;
  if (!pending) return;
  session.pending = null;
  clearTimeout(pending.timer);
  if (result instanceof Error) pending.reject(result);
  else pending.resolve(result);
}

function takeSequence(session: SetupSession): number {
  const sequence = takeWifiRequestSequence(session.sequence);
  session.sequence = sequence.next;
  return sequence.seq;
}

function validateCredentials(ssid: string, password: string): void {
  const ssidBytes = encodeUtf8(ssid);
  const passwordBytes = encodeUtf8(password);
  if (ssidBytes.length < 1 || ssidBytes.length > 20 || hasControl(ssid)) {
    throw new Error("WiFi 名称必须为 1 至 20 个字节且不能包含控制字符");
  }
  if (passwordBytes.length > 32 || hasControl(password)) {
    throw new Error("WiFi 密码不能超过 32 个字节或包含控制字符");
  }
}

function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function ensureCurrent(generation: number): void {
  if (!isCurrent(generation)) throw new Error("已取消本次配网");
}

function isCurrent(generation: number): boolean {
  return activeRun?.generation === generation;
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const result = new Uint8Array(left.length + right.length);
  result.set(left);
  result.set(right, left.length);
  return result;
}

function readableError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "object" && error !== null && "errMsg" in error) {
    return new Error(String(error.errMsg));
  }
  return new Error(String(error));
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
