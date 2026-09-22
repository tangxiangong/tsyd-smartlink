import { tcpSocketBudget, TcpSocketBudgetError } from "./tcp-socket-budget";
import { INJECTION_PROFILE_ID } from "../protocol/injection-protocol";
import {
  CPR_PROFILE_ID,
  INFUSION_PROFILE_ID,
  FrameType,
  createCprFrame,
  decodeHelloAckPayload,
  type FrameType as FrameTypeValue,
} from "../protocol/cpr-protocol";
import { createDeviceFrame, encodeDeviceFrame } from "../protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../protocol/wifi-envelope";
import { recordProbeError, type LanProbeDiagnostics } from "./lan-permission";
import { bindSocketToWifi, type LanTcpSocket } from "./wifi-interface";

export const DEVICE_TCP_PORT = 18_080;
/** Desktop `TRUSTED_PROBE_CONNECT_TIMEOUT_MS`. */
const PROBE_CONNECT_TIMEOUT_MS = 400;
/** Desktop `TRUSTED_PROBE_RESPONSE_TIMEOUT_MS`. */
const PROBE_RESPONSE_TIMEOUT_MS = 700;
/**
 * WeChat documents no cap on concurrent TCPSocket instances, so start at a value
 * every mobile OS handles comfortably and let `runBoundedProbes` discover the
 * real ceiling if socket creation ever fails.
 */
const DEFAULT_PROBE_CONCURRENCY = 4;
/** Bounds the back-off loop so a permanently refusing platform still terminates. */
const MAX_CAPACITY_RETRIES = 2;
/** Desktop `supports_directed_broadcast` only trusts prefixes of /30 or shorter. */
const MAX_SCAN_PREFIX_LENGTH = 30;
/** Desktop `lan_discovery_candidates` widens every scan to at least a /24. */
const MIN_SCAN_PREFIX_LENGTH = 24;
const NEIGHBOUR_RADIUS = 8;
const DHCP_POOL_START = 100;
const DHCP_POOL_END = 150;

export interface LanDevice {
  host: string;
  port: number;
  endpoint: string;
  productNumber: string | null;
  model: string;
  firmware: string;
  profileId: number;
  protocolVersion: string;
}

/** Signals that the phone itself cannot see a usable local network. */
export class LanUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LanUnavailableError";
  }
}

/** Signals that the platform refused to create another socket right now. */
export class ProbeCapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeCapacityError";
  }
}

/**
 * Orders the addresses worth probing on the phone's own subnet.
 *
 * The mini program cannot afford the desktop's 32-way fan-out, so ordering does
 * the work concurrency cannot: remembered addresses first, then the neighbours of
 * the phone's own lease, then the range most routers hand out from.
 */
export function lanDiscoveryCandidates(
  localip: string | undefined,
  netmask?: string,
  options: { preferred?: readonly string[]; exclude?: readonly string[] } = {},
): string[] {
  const address = parseIpv4(localip);
  const mask = parseIpv4(netmask) ?? parseIpv4("255.255.255.0");
  if (!address || !mask) return [];
  if (address[0] === 169 && address[1] === 254) return [];

  const prefixLength = prefixLengthOf(mask);
  if (prefixLength === null || prefixLength > MAX_SCAN_PREFIX_LENGTH) return [];
  const scanPrefix = Math.max(prefixLength, MIN_SCAN_PREFIX_LENGTH);
  const scanMask = scanPrefix === 0 ? 0 : (0xffff_ffff << (32 - scanPrefix)) >>> 0;

  const own = toUint32(address);
  const network = (own & scanMask) >>> 0;
  const broadcast = (network | (~scanMask >>> 0)) >>> 0;
  if (broadcast - network < 2) return [];

  const excluded = new Set([formatIpv4(own), ...(options.exclude ?? [])]);
  const inRange = (host: string) => {
    const parsed = parseIpv4(host);
    if (!parsed) return false;
    const value = toUint32(parsed);
    return value > network && value < broadcast;
  };

  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (host: string) => {
    if (excluded.has(host) || seen.has(host)) return;
    seen.add(host);
    ordered.push(host);
  };

  for (const host of options.preferred ?? []) {
    if (inRange(host)) push(host);
  }
  for (let distance = 1; distance <= NEIGHBOUR_RADIUS; distance += 1) {
    for (const value of [own - distance, own + distance]) {
      if (value > network && value < broadcast) push(formatIpv4(value >>> 0));
    }
  }

  const remaining: string[] = [];
  for (let value = network + 1; value < broadcast; value += 1) {
    remaining.push(formatIpv4(value >>> 0));
  }
  const bucket = (host: string) => {
    const last = Number(host.split(".")[3]);
    if (last >= DHCP_POOL_START && last <= DHCP_POOL_END) return 0;
    if (last < DHCP_POOL_START) return 1;
    return 2;
  };
  remaining.sort((left, right) => bucket(left) - bucket(right));
  remaining.forEach(push);
  return ordered;
}

/**
 * Runs `probe` over `items` with a bounded, self-limiting fan-out and resolves
 * with the first non-null result.
 *
 * The concurrency ceiling halves whenever a probe reports that the platform ran
 * out of sockets, and the refused item is retried, so the pool converges on
 * whatever the runtime actually allows instead of a hard-coded guess.
 */
export async function runBoundedProbes<T, R>(
  items: readonly T[],
  probe: (item: T) => Promise<R | null>,
  options: { initialConcurrency?: number; isCancelled?: () => boolean } = {},
): Promise<R | null> {
  const queue = [...items];
  if (queue.length === 0) return null;
  const isCancelled = options.isCancelled ?? (() => false);
  const retries = new Map<T, number>();
  let ceiling = Math.max(1, options.initialConcurrency ?? DEFAULT_PROBE_CONCURRENCY);
  let inFlight = 0;
  let found: R | null = null;
  let budgetError: TcpSocketBudgetError | null = null;

  return new Promise<R | null>((resolve, reject) => {
    const settleIfIdle = () => {
      if (inFlight === 0) {
        if (budgetError && found === null && !isCancelled()) reject(budgetError);
        else resolve(found);
      }
    };

    const pump = () => {
      if (found !== null || budgetError || isCancelled()) {
        settleIfIdle();
        return;
      }
      while (inFlight < ceiling && queue.length > 0) {
        const item = queue.shift() as T;
        inFlight += 1;
        probe(item)
          .then((result) => {
            if (result !== null && found === null) found = result;
          })
          .catch((error: unknown) => {
            if (error instanceof TcpSocketBudgetError) {
              budgetError = error;
              return;
            }
            if (!(error instanceof ProbeCapacityError)) return;
            // Back off and give this address another chance once sockets free up.
            ceiling = Math.max(1, Math.floor(ceiling / 2));
            const attempts = (retries.get(item) ?? 0) + 1;
            retries.set(item, attempts);
            // At a ceiling of one a further refusal means the platform can create
            // no socket at all, so stop requeuing instead of spinning forever.
            if (attempts <= MAX_CAPACITY_RETRIES) queue.push(item);
          })
          .then(() => {
            inFlight -= 1;
            pump();
          });
      }
      if (queue.length === 0) settleIfIdle();
    };

    pump();
  });
}

/**
 * Opens a short-lived link and reads the device identity from its HelloAck.
 *
 * Deliberately unauthenticated: the desktop probe does the same, so listing LAN
 * devices never needs a PIN and never risks tripping the lockout counter.
 */
export async function probeLanDevice(
  host: string,
  port: number = DEVICE_TCP_PORT,
  options: {
    createSocket?: () => LanTcpSocket;
    diagnostics?: LanProbeDiagnostics;
    /** A user-requested reconnect may use the reserved connection slots. */
    forConnection?: boolean;
  } = {},
): Promise<LanDevice | null> {
  const { createSocket = () => defaultSocketFactory(options.forConnection ?? false), diagnostics } = options;
  let socket: LanTcpSocket;
  try {
    socket = createSocket();
    probeOrder.set(`${host}:${port}`, ++probeSequence);
  } catch (error) {
    if (error instanceof TcpSocketBudgetError) throw error;
    throw new ProbeCapacityError(errorText(error));
  }

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const parser = new WifiEnvelopeParser();

  return new Promise<LanDevice | null>((resolve) => {
    const finish = (result: LanDevice | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // The platform may already have torn the socket down.
      }
      resolve(result);
    };

    timer = setTimeout(() => finish(null), PROBE_CONNECT_TIMEOUT_MS);
    socket.onError((error) => {
      // A denied iOS local-network permission surfaces here as a routing error.
      recordProbeError(diagnostics, error?.errMsg);
      finish(null);
    });
    socket.onClose(() => finish(null));
    socket.onMessage(({ message }) => {
      for (const decoded of parser.push(message)) {
        if (decoded instanceof Error) return finish(null);
        if (decoded.profileId !== CPR_PROFILE_ID && decoded.profileId !== INFUSION_PROFILE_ID && decoded.profileId !== INJECTION_PROFILE_ID) continue;
        if (decoded.opcode !== FrameType.HelloAck) continue;
        try {
          const info = decodeHelloAckPayload(decoded.payload, decoded.profileId);
          return finish({
            host,
            port,
            endpoint: `${host}:${port}`,
            productNumber: info.productNumber,
            model: info.model,
            firmware: info.firmware,
            profileId: info.profileId,
            protocolVersion: info.protocolVersion,
          });
        } catch {
          return finish(null);
        }
      }
    });
    socket.onConnect(() => {
      if (settled) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => finish(null), PROBE_RESPONSE_TIMEOUT_MS);
      try {
        bindSocketToWifi(socket);
        socket.write(helloDatagram());
      } catch {
        finish(null);
      }
    });

    try {
      socket.connect({ address: host, port, timeout: PROBE_CONNECT_TIMEOUT_MS });
    } catch {
      // An address the platform refuses to dial is simply not a device.
      finish(null);
    }
  });
}

/** Desktop `trusted_wifi_devices::device_id`. */
export function trustedDeviceId(
  productNumber: string | null | undefined,
  advertisedName: string,
): string | null {
  const identity = (productNumber ?? "").trim() || advertisedName.trim();
  return identity === "" ? null : identity;
}

/**
 * Decides whether a probed device is the one just provisioned over SoftAP.
 *
 * The HelloAck product number may carry the full model name or only the serial
 * tail, so accept either while still keying on the unique eight-digit serial.
 */
export function matchesSetupIdentity(
  productNumber: string | null | undefined,
  displayName: string,
  productSuffix: string,
): boolean {
  const probed = normalizeIdentity(productNumber ?? "");
  if (probed === "") return false;
  if (productSuffix === "") return probed === normalizeIdentity(displayName);
  return probed === normalizeIdentity(displayName) || probed.endsWith(normalizeIdentity(productSuffix));
}

function normalizeIdentity(value: string): string {
  return value.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
}

function helloDatagram(): ArrayBuffer {
  const envelopes = [CPR_PROFILE_ID, INFUSION_PROFILE_ID, INJECTION_PROFILE_ID].map((profileId) => {
    const frame = createCprFrame(FrameType.Hello as FrameTypeValue, 1, [], profileId);
    const raw = encodeDeviceFrame(
      createDeviceFrame(profileId, frame.frameType, frame.seq, frame.payload),
    );
    return encodeWifiEnvelope(raw);
  });
  const total = envelopes.reduce((sum, envelope) => sum + envelope.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const envelope of envelopes) {
    bytes.set(envelope, offset);
    offset += envelope.length;
  }
  return bytes.buffer as ArrayBuffer;
}

function defaultSocketFactory(forConnection: boolean): LanTcpSocket {
  return tcpSocketBudget.create(() => (wx as unknown as { createTCPSocket(): LanTcpSocket }).createTCPSocket(), !forConnection);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "errMsg" in error) {
    return String((error as { errMsg: unknown }).errMsg);
  }
  return String(error);
}

function parseIpv4(value: string | undefined): number[] | null {
  if (typeof value !== "string") return null;
  const parts = value.trim().split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? octets
    : null;
}

function toUint32(octets: number[]): number {
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

function formatIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff].join(".");
}

function prefixLengthOf(mask: number[]): number | null {
  const value = toUint32(mask);
  if (value === 0) return 0;
  const ones = 32 - Math.log2(0x1_0000_0000 - value);
  return Number.isInteger(ones) ? ones : null;
}

// Failed-to-create sockets do not advance discovery. Stable sorting retains the
// preferred/neighbour ordering among addresses that have never been attempted.
const probeOrder = new Map<string, number>();
let probeSequence = 0;
export function orderUnprobedHosts(hosts: readonly string[], port = DEVICE_TCP_PORT): string[] {
  return [...hosts].sort((a, b) =>
    (probeOrder.get(`${a}:${port}`) ?? 0) - (probeOrder.get(`${b}:${port}`) ?? 0));
}

export function orderProbeEndpoints<T extends { host: string; port: number }>(endpoints: readonly T[]): T[] {
  return [...endpoints].sort((a, b) =>
    (probeOrder.get(`${a.host}:${a.port}`) ?? 0) - (probeOrder.get(`${b.host}:${b.port}`) ?? 0));
}
