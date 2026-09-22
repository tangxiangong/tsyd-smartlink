import { tcpSocketBudget } from "../services/tcp-socket-budget";
import { injectionModel, INJECTION_PROFILE_ID } from "../protocol/injection-protocol";
import {
  CPR_PROFILE_ID,
  INFUSION_PROFILE_ID,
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
import { encodeUtf8 } from "../protocol/utf8";
import { loadBroadcastAddresses } from "../services/lan-broadcast";
import { findLanDevice } from "../services/lan-reconnect";
import {
  createLanProbeDiagnostics,
  withLanGuidance,
} from "../services/lan-permission";
import { matchesSetupIdentity } from "../services/lan-discovery";
import { bindSocketToWifi, refreshWifiInterface } from "../services/wifi-interface";
import { takeWifiRequestSequence } from "./wifi-request-sequence";
import { infusionPumpModelName } from "../services/device-identification";

interface TcpSocket {
  connect(options: { address: string; port: number; timeout?: number }): void;
  write(data: ArrayBuffer): void;
  close(): void;
  onConnect(callback: () => void): void;
  onMessage(callback: (result: { message: ArrayBuffer }) => void): void;
  onError(callback: (error: { errMsg?: string }) => void): void;
  onClose(callback: () => void): void;
}

interface UdpSocket {
  bind(port?: number): number;
  send(options: { address: string; port: number; message: ArrayBuffer }): void;
  close(): void;
  onMessage(
    callback: (result: {
      message: ArrayBuffer;
      remoteInfo: { address: string; port: number };
    }) => void,
  ): void;
  onError(callback: (error: { errMsg?: string }) => void): void;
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
  profileId: number;
}

interface ResultSession {
  socket: UdpSocket;
  broadcasts: string[];
  peer: { address: string; port: number } | null;
  sequence: number;
  inbox: Array<{ frame: CprFrame; source: { address: string; port: number } }>;
  profileId: number;
}

export type SoftApOnboardingPhase =
  | "joiningSetupNetwork"
  | "contactingDevice"
  | "sendingCredentials"
  | "restoringNetwork"
  | "waitingForDeviceNetwork";

/**
 * Socket construction seams.
 *
 * The provisioning frame sequence is the highest-risk part of this port, so it
 * has to be exercisable without a device. Only socket creation is injected;
 * everything else still runs the real code path.
 */
export interface SoftApTransport {
  createTcpSocket?: () => TcpSocket;
  createUdpSocket?: () => UdpSocket;
}

export interface SoftApProvisionRequest {
  setupSsid: string;
  setupPassword: string;
  pairingPin: string;
  targetSsid: string;
  targetPassword: string;
  /** Identity advertised by the setup hotspot, used to recognise the device again. */
  deviceDisplayName: string;
  productSuffix: string;
  onPhase?: (phase: SoftApOnboardingPhase) => void;
  transport?: SoftApTransport;
}

/** The device rejected the PIN; retrying the same credential cannot succeed. */
export class SoftApPairingPinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SoftApPairingPinError";
  }
}

/** A link-level failure that a fresh session may still recover from. */
class SoftApTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SoftApTransportError";
  }
}

const SETUP_HOST = "192.168.240.1";
const DEVICE_PORT = 18_080;
/** Whole-transaction budget for the SoftAP control link and for the result window. */
const SESSION_TOTAL_WAIT_MS = 20_000;
const TCP_ATTEMPT_WAIT_MS = 2_000;
const TCP_SESSION_RETRY_DELAY_MS = 500;
/*
 * A completed TCP handshake does not mean the device has published its derived
 * socket seed yet; it reconciles every 200 ms. Cover several cycles before the
 * first authenticated frame so it is not dropped. Desktop: SOFTAP_TCP_SEED_SETTLE.
 */
const TCP_SEED_SETTLE_MS = 1_000;
const RESPONSE_TIMEOUT_MS = 3_000;
const NETWORK_RESTORE_WAIT_MS = 30_000;
const NETWORK_RESTORE_POLL_MS = 700;
const UDP_REQUEST_RETRY_MS = 350;
const PROVISION_RESULT_WAIT_MS = 60_000;
/** Let the device finish its own DHCP handshake before sweeping for it. */
const PROVISION_SWEEP_DELAY_MS = 2_500;
const PROVISION_SWEEP_RETRY_MS = 1_500;
const PROVISION_ACK_REPEATS = 3;
const PROVISION_ACK_SPACING_MS = 50;
const CREDENTIAL_CHUNK_LENGTH = 27;
const SSID_MAX_BYTES = 20;
const PASSWORD_MAX_BYTES = 32;

let activeRun: {
  generation: number;
  session: SetupSession | null;
  result: ResultSession | null;
  sessionId: number | null;
  transport: Required<SoftApTransport>;
  profileId: number;
} | null = null;
let nextGeneration = 1;

export async function provisionWifiOverSoftAp(
  request: SoftApProvisionRequest,
): Promise<WifiProvisionEndpoint> {
  const { setupSsid, setupPassword, pairingPin, targetSsid, targetPassword, onPhase } = request;
  validatePairingPin(pairingPin);
  validateCredentials(targetSsid, targetPassword);
  cancelSoftApOnboarding();
  const generation = nextGeneration++;
  activeRun = {
    generation,
    session: null,
    result: null,
    sessionId: null,
    profileId: injectionModel(request.deviceDisplayName) ? INJECTION_PROFILE_ID : infusionPumpModelName(request.deviceDisplayName) ? INFUSION_PROFILE_ID : CPR_PROFILE_ID,
    transport: {
      createTcpSocket:
        request.transport?.createTcpSocket ??
        (() => tcpSocketBudget.create(() => (wx as unknown as { createTCPSocket(): TcpSocket }).createTCPSocket())),
      createUdpSocket:
        request.transport?.createUdpSocket ??
        (() => (wx as unknown as { createUDPSocket(): UdpSocket }).createUDPSocket()),
    },
  };
  try {
    onPhase?.("joiningSetupNetwork");
    await wx.startWifi();
    await wx.connectWifi({ SSID: setupSsid, password: setupPassword, maunal: false });
    ensureCurrent(generation);
    await refreshWifiInterface();

    onPhase?.("contactingDevice");
    const { session, sessionId } = await prepareProvisionTransaction(generation, pairingPin, {
      targetSsid,
      targetPassword,
      onPhase,
    });

    /*
     * The armed transaction is committed without waiting: running AT+WJAP tears
     * down the AP, its TCP server and the current socket seed, so the response
     * to this frame can never arrive on this link. Desktop: trigger_wifi_provision_commit.
     */
    writeFrame(session, createCprFrame(FrameType.WifiProvisionCommit, takeSequence(session), [], session.profileId));
    closeSetupSession(generation);

    onPhase?.("restoringNetwork");
    await restoreTargetNetwork(generation, targetSsid, targetPassword);

    onPhase?.("waitingForDeviceNetwork");
    return await resolveProvisionOutcome(generation, pairingPin, sessionId, {
      displayName: request.deviceDisplayName,
      productSuffix: request.productSuffix,
    });
  } catch (error) {
    if (!isCurrent(generation)) throw new Error("已取消本次配网");
    sendBestEffortCancel(generation);
    throw readableError(error);
  } finally {
    const current = activeRun;
    if (current?.generation === generation) {
      current.session?.socket.close();
      current.result?.socket.close();
      activeRun = null;
    }
  }
}

export function cancelSoftApOnboarding(): void {
  const current = activeRun;
  if (!current) return;
  // Tell firmware to abandon an armed transaction before closing the only
  // control link. The frame is best-effort because cancellation may race a
  // SoftAP teardown.
  sendBestEffortCancel(current.generation);
  activeRun = null;
  current.session?.socket.close();
  current.result?.socket.close();
}

/**
 * Authenticates, uploads the target credentials and arms the commit, retrying the
 * whole exchange from BEGIN whenever the SoftAP link drops mid-transaction.
 *
 * Returns only once the device has acknowledged the armed commit, so the trigger
 * that follows can safely lose its response. Desktop: prepare_softap_provision_transaction.
 */
async function prepareProvisionTransaction(
  generation: number,
  pairingPin: string,
  credentials: {
    targetSsid: string;
    targetPassword: string;
    onPhase?: (phase: SoftApOnboardingPhase) => void;
  },
): Promise<{ session: SetupSession; sessionId: number }> {
  const deadline = Date.now() + SESSION_TOTAL_WAIT_MS;
  let expectedSessionId: number | null = null;
  let lastError: Error = new SoftApTransportError("无法完成设备临时热点配网事务");

  while (Date.now() < deadline) {
    ensureCurrent(generation);
    const { session, sessionId } = await connectAndAuthenticate(generation, pairingPin, deadline);
    if (expectedSessionId !== null && expectedSessionId !== sessionId) {
      throw new Error("设备在配网过程中重新启动，请重新开始配网");
    }
    expectedSessionId = sessionId;
    requireRun(generation).session = session;
    requireRun(generation).sessionId = sessionId;

    try {
      credentials.onPhase?.("sendingCredentials");
      await uploadCredentials(
        session,
        generation,
        credentials.targetSsid,
        credentials.targetPassword,
      );
      // Phase one of the commit: the device confirms it holds the credentials
      // before anything switches the Wi-Fi link. Desktop: arm_wifi_provision_commit.
      await request(
        session,
        generation,
        FrameType.WifiProvisionCommit,
        [],
        [FrameType.Ack],
        RESPONSE_TIMEOUT_MS,
      );
      return { session, sessionId };
    } catch (error) {
      const failure = readableError(error);
      if (!(failure instanceof SoftApTransportError) || Date.now() >= deadline) throw failure;
      lastError = failure;
      session.socket.close();
      requireRun(generation).session = null;
      await delay(TCP_SESSION_RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

/**
 * Treats connecting and authenticating as one recoverable step: the handshake can
 * complete before the device publishes its socket seed, and only that class of
 * failure is worth a fresh attempt. Desktop: connect_and_authenticate_softap_at.
 */
async function connectAndAuthenticate(
  generation: number,
  pairingPin: string,
  deadline: number,
): Promise<{ session: SetupSession; sessionId: number }> {
  let lastError: Error = new SoftApTransportError("无法连接设备临时热点服务");
  while (Date.now() < deadline) {
    ensureCurrent(generation);
    let session: SetupSession;
    try {
      session = await openSetupSocket(generation, Math.min(TCP_ATTEMPT_WAIT_MS, deadline - Date.now()));
    } catch (error) {
      lastError = readableError(error);
      if (!(lastError instanceof SoftApTransportError) || Date.now() >= deadline) throw lastError;
      await delay(TCP_SESSION_RETRY_DELAY_MS);
      continue;
    }

    await delay(TCP_SEED_SETTLE_MS);
    try {
      ensureCurrent(generation);
      const auth = await request(
        session,
        generation,
        FrameType.AuthRequest,
        encodeUtf8(pairingPin),
        [FrameType.AuthResult],
        RESPONSE_TIMEOUT_MS,
      );
      assertSetupAuthAccepted(auth.payload);
      const challenge = await request(
        session,
        generation,
        FrameType.SetupAuthBegin,
        [],
        [FrameType.SetupAuthChallenge],
        RESPONSE_TIMEOUT_MS,
      );
      return { session, sessionId: decodeSetupAuthChallenge(challenge.payload).sessionId };
    } catch (error) {
      session.socket.close();
      lastError = readableError(error);
      if (!(lastError instanceof SoftApTransportError) || Date.now() >= deadline) throw lastError;
      await delay(TCP_SESSION_RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

async function uploadCredentials(
  session: SetupSession,
  generation: number,
  targetSsid: string,
  targetPassword: string,
): Promise<void> {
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
}

async function restoreTargetNetwork(
  generation: number,
  targetSsid: string,
  targetPassword: string,
): Promise<void> {
  const deadline = Date.now() + NETWORK_RESTORE_WAIT_MS;
  let joined = false;
  while (Date.now() < deadline) {
    ensureCurrent(generation);
    if (!joined) {
      try {
        await wx.connectWifi({ SSID: targetSsid, password: targetPassword });
        joined = true;
      } catch {
        // The system may still be tearing down the setup association.
      }
    }
    if (await isConnectedTo(targetSsid)) {
      await refreshWifiInterface();
      return;
    }
    await delay(NETWORK_RESTORE_POLL_MS);
  }
  throw new Error(`未能重新连接 ${targetSsid}，请在系统 Wi-Fi 设置中手动连接后重试`);
}

/**
 * Resolves where the device landed on the target LAN, racing two independent paths.
 *
 * The UDP path mirrors desktop and is the only one that can report the device's
 * own failure reason, but WeChat's outbound broadcast is unreliable on iOS. The
 * TCP path sweeps the subnet for a device whose HelloAck identity matches the
 * setup hotspot, and needs nothing but unicast. Whichever answers first wins, so
 * neither platform's limitation can stall onboarding; a device-reported failure
 * from UDP is definitive and cancels the sweep.
 */
async function resolveProvisionOutcome(
  generation: number,
  pairingPin: string,
  sessionId: number,
  identity: { displayName: string; productSuffix: string },
): Promise<WifiProvisionEndpoint> {
  let settled = false;
  let definitive: Error | null = null;
  const done = () => settled || definitive !== null || !isCurrent(generation);

  const broadcast = discoverProvisionResult(generation, pairingPin, sessionId)
    .then((endpoint) => {
      settled = true;
      return endpoint;
    })
    .catch((error: unknown) => {
      const failure = readableError(error);
      // Only a device-reported outcome is definitive; transport failures just
      // mean this path is unavailable on the current platform.
      if (!(failure instanceof SoftApTransportError)) definitive = failure;
      throw failure;
    });

  const diagnostics = createLanProbeDiagnostics();
  const sweep = (async () => {
    // Give the device a moment to obtain its own lease before sweeping.
    await delay(PROVISION_SWEEP_DELAY_MS);
    const deadline = Date.now() + PROVISION_RESULT_WAIT_MS;
    while (!done() && Date.now() < deadline) {
      const device = await findLanDevice({
        isCancelled: done,
        diagnostics,
        match: (candidate) =>
          matchesSetupIdentity(candidate.productNumber, identity.displayName, identity.productSuffix),
      }).catch(() => null);
      if (device) {
        settled = true;
        return { host: device.host, port: device.port };
      }
      if (done()) break;
      await delay(PROVISION_SWEEP_RETRY_MS);
    }
    throw new SoftApTransportError(
      withLanGuidance("未能在局域网中找到已配网设备。", diagnostics),
    );
  })();

  return firstSuccess([broadcast, sweep], () => definitive);
}

/** Resolves with the first fulfilled promise, preferring a definitive failure. */
async function firstSuccess<T>(
  attempts: Array<Promise<T>>,
  definitive: () => Error | null,
): Promise<T> {
  let lastError: Error = new SoftApTransportError("未能确认设备配网结果");
  let pending = attempts.length;
  return new Promise<T>((resolve, reject) => {
    for (const attempt of attempts) {
      attempt.then(
        (value) => resolve(value),
        (error: unknown) => {
          lastError = readableError(error);
          pending -= 1;
          const fatal = definitive();
          if (fatal) reject(fatal);
          else if (pending === 0) reject(lastError);
        },
      );
    }
  });
}

/**
 * Discovers the provisioning outcome on the target LAN over UDP.
 *
 * The device only opens its result UDP server for the current SoftAP session, and
 * the first client that clears the PIN and matches the session challenge becomes
 * the reply target. Desktop: SoftApUdpSession.
 */
async function discoverProvisionResult(
  generation: number,
  pairingPin: string,
  sessionId: number,
): Promise<WifiProvisionEndpoint> {
  const session = await openResultSession(generation);
  requireRun(generation).result = session;
  const deadline = Date.now() + PROVISION_RESULT_WAIT_MS;

  const auth = await udpRequest(
    session,
    generation,
    FrameType.AuthRequest,
    encodeUtf8(pairingPin),
    [FrameType.AuthResult],
    deadline,
  );
  assertSetupAuthAccepted(auth.payload);

  const challenge = await udpRequest(
    session,
    generation,
    FrameType.SetupAuthBegin,
    [],
    [FrameType.SetupAuthChallenge],
    deadline,
  );
  if (decodeSetupAuthChallenge(challenge.payload).sessionId !== sessionId) {
    throw new Error("发现的设备与本次配网不匹配，请重新开始配网");
  }

  const result = await udpRequest(
    session,
    generation,
    FrameType.WifiProvisionCommit,
    [],
    [FrameType.WifiProvisionResult],
    deadline,
  );
  const endpoint = decodeWifiProvisionResult(result.payload);
  const ack = createWifiProvisionAck(result.seq, sessionId, session.profileId);
  for (let attempt = 0; attempt < PROVISION_ACK_REPEATS; attempt += 1) {
    sendUdpFrame(session, ack, session.peer);
    if (attempt < PROVISION_ACK_REPEATS - 1) await delay(PROVISION_ACK_SPACING_MS);
  }
  return endpoint;
}

function openResultSession(generation: number): Promise<ResultSession> {
  return loadBroadcastAddresses().then((broadcasts) => {
    ensureCurrent(generation);
    const socket = requireRun(generation).transport.createUdpSocket();
    const session: ResultSession = {
      socket,
      broadcasts,
      peer: null,
      sequence: 1,
      inbox: [],
      profileId: requireRun(generation).profileId,
    };
    socket.bind();
    socket.onMessage(({ message, remoteInfo }) => {
      if (!isCurrent(generation)) return;
      // Each datagram carries whole envelopes, so decode it in isolation.
      for (const decoded of new WifiEnvelopeParser().push(message)) {
        if (decoded instanceof Error) continue;
        if (decoded.profileId !== session.profileId) continue;
        session.inbox.push({
          frame: createCprFrame(
            decoded.opcode as FrameTypeValue,
            decoded.seq,
            decoded.payload,
            decoded.profileId,
          ),
          source: remoteInfo,
        });
      }
    });
    socket.onError(() => undefined);
    return session;
  });
}

async function udpRequest(
  session: ResultSession,
  generation: number,
  frameType: FrameTypeValue,
  payload: ArrayLike<number>,
  expected: readonly FrameTypeValue[],
  deadline: number,
): Promise<CprFrame> {
  const seq = takeUdpSequence(session);
  const frame = createCprFrame(frameType, seq, payload, session.profileId);
  session.inbox = [];
  let nextSend = 0;
  while (Date.now() < deadline) {
    ensureCurrent(generation);
    if (Date.now() >= nextSend) {
      if (session.peer) {
        sendUdpFrame(session, frame, session.peer);
      } else {
        let sent = false;
        for (const address of session.broadcasts) {
          try {
            sendUdpFrame(session, frame, { address, port: DEVICE_PORT });
            sent = true;
          } catch {
            // Try the remaining targets before giving up on this attempt.
          }
        }
        if (!sent) throw new SoftApTransportError("无法在当前网络中广播设备发现请求");
      }
      nextSend = Date.now() + UDP_REQUEST_RETRY_MS;
    }
    const received = session.inbox.splice(0, session.inbox.length);
    for (const { frame: response, source } of received) {
      if (response.seq !== seq) continue;
      if (expected.includes(response.frameType)) {
        session.peer = source;
        return response;
      }
      if (response.frameType === FrameType.Error || response.frameType === FrameType.Nack) {
        throw new Error("设备拒绝了配网结果请求");
      }
    }
    await delay(60);
  }
  throw new SoftApTransportError("等待设备上报配网结果超时");
}

function sendUdpFrame(
  session: ResultSession,
  frame: CprFrame,
  target: { address: string; port: number } | null,
): void {
  if (!target) throw new SoftApTransportError("尚未发现设备的配网结果服务");
  const raw = encodeDeviceFrame(
    createDeviceFrame(frame.profileId, frame.frameType, frame.seq, frame.payload),
  );
  const encoded = Uint8Array.from(encodeWifiEnvelope(raw));
  session.socket.send({
    address: target.address,
    port: target.port,
    message: encoded.buffer as ArrayBuffer,
  });
}

function openSetupSocket(generation: number, connectTimeoutMs: number): Promise<SetupSession> {
  return new Promise((resolve, reject) => {
    const socket = requireRun(generation).transport.createTcpSocket();
    const session: SetupSession = {
      socket,
      parser: new WifiEnvelopeParser(),
      pending: null,
      sequence: 1,
      connected: false,
      profileId: requireRun(generation).profileId,
    };
    let settled = false;
    const timeout = Math.max(500, connectTimeoutMs);
    const timer = setTimeout(
      () => finish(new SoftApTransportError("连接设备临时热点超时")),
      timeout,
    );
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
    socket.onError((error) =>
      finish(new SoftApTransportError(error.errMsg ?? "临时热点 TCP 连接失败")),
    );
    // The setup hotspot has no internet, so Android would otherwise keep routing
    // through cellular and never reach the device.
    bindSocketToWifi(socket);
    socket.connect({ address: SETUP_HOST, port: DEVICE_PORT, timeout });
  });
}

function bindSession(session: SetupSession, generation: number): void {
  session.socket.onMessage(({ message }) => {
    if (!isCurrent(generation)) return;
    for (const decoded of session.parser.push(message)) {
      if (decoded instanceof Error) {
        settle(session, decoded);
        continue;
      }
      dispatch(session, decoded);
    }
  });
  session.socket.onError(() =>
    settle(session, new SoftApTransportError("设备临时热点通信中断")),
  );
  session.socket.onClose(() => {
    session.connected = false;
    settle(session, new SoftApTransportError("设备临时热点已断开"));
  });
}

function dispatch(session: SetupSession, generic: DeviceFrame): void {
  if (generic.profileId !== session.profileId || !session.pending) return;
  const frame = createCprFrame(generic.opcode as FrameTypeValue, generic.seq, generic.payload, generic.profileId);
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
    session.pending = {
      seq,
      expected,
      resolve,
      reject,
      timer: setTimeout(
        () => settle(session, new SoftApTransportError("等待设备配网响应超时")),
        timeoutMs,
      ),
    };
  });
  try {
    writeFrame(session, createCprFrame(frameType, seq, payload, session.profileId));
  } catch (error) {
    settle(session, readableError(error));
  }
  return response;
}

function writeFrame(session: SetupSession, frame: CprFrame): void {
  if (!session.connected) throw new SoftApTransportError("设备临时热点未连接");
  const raw = encodeDeviceFrame(
    createDeviceFrame(frame.profileId, frame.frameType, frame.seq, frame.payload),
  );
  const encoded = Uint8Array.from(encodeWifiEnvelope(raw));
  session.socket.write(encoded.buffer as ArrayBuffer);
}

function settle(session: SetupSession, result: CprFrame | Error): void {
  const pending = session.pending;
  if (!pending) return;
  session.pending = null;
  clearTimeout(pending.timer);
  if (result instanceof Error) pending.reject(result);
  else pending.resolve(result);
}

function assertSetupAuthAccepted(payload: Uint8Array): void {
  if (payload.length !== 1) throw new Error("设备返回了无效的配对结果");
  if (payload[0] === 0) return;
  if (payload[0] === 2) {
    throw new SoftApPairingPinError("配对失败次数过多，请 30 秒后重试");
  }
  if (payload[0] === 1 || payload[0] === 3) {
    throw new SoftApPairingPinError("设备 PIN 不正确，请重新输入");
  }
  throw new Error("设备返回了无效的配对结果");
}

function closeSetupSession(generation: number): void {
  const current = requireRun(generation);
  current.session?.socket.close();
  current.session = null;
}

function sendBestEffortCancel(generation: number): void {
  const current = activeRun;
  if (current?.generation !== generation || !current.session || !current.sessionId) return;
  try {
    writeFrame(
      current.session,
      createWifiOnboardingCancel(
        takeSequence(current.session),
        current.sessionId,
        1,
        current.profileId,
      ),
    );
  } catch {
    // The setup link may already be gone after the device joins the target network.
  }
}

async function isConnectedTo(ssid: string): Promise<boolean> {
  try {
    const current = await wx.getConnectedWifi({ partialInfo: false });
    return current.wifi?.SSID === ssid;
  } catch {
    return false;
  }
}

function takeSequence(session: SetupSession): number {
  const sequence = takeWifiRequestSequence(session.sequence);
  session.sequence = sequence.next;
  return sequence.seq;
}

function takeUdpSequence(session: ResultSession): number {
  const sequence = takeWifiRequestSequence(session.sequence);
  session.sequence = sequence.next;
  return sequence.seq;
}

function validatePairingPin(pin: string): void {
  if (!/^[0-9]{6}$/.test(pin)) throw new Error("设备 PIN 格式不正确");
}

function validateCredentials(ssid: string, password: string): void {
  const ssidBytes = encodeUtf8(ssid);
  const passwordBytes = encodeUtf8(password);
  if (ssidBytes.length < 1 || ssidBytes.length > SSID_MAX_BYTES || hasControl(ssid)) {
    throw new Error("Wi-Fi 名称必须为 1 至 20 个字节且不能包含控制字符");
  }
  if (passwordBytes.length > PASSWORD_MAX_BYTES || hasControl(password)) {
    throw new Error("Wi-Fi 密码不能超过 32 个字节或包含控制字符");
  }
}

function hasControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
}

function requireRun(generation: number) {
  ensureCurrent(generation);
  return activeRun!;
}

function ensureCurrent(generation: number): void {
  if (!isCurrent(generation)) throw new Error("已取消本次配网");
}

function isCurrent(generation: number): boolean {
  return activeRun?.generation === generation;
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
