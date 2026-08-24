import {
  DEVICE_TCP_PORT,
  LanUnavailableError,
  lanDiscoveryCandidates,
  probeLanDevice,
  runBoundedProbes,
  trustedDeviceId,
  type LanDevice,
} from "./lan-discovery";
import { loadLocalAddress } from "./lan-broadcast";
import { createLanProbeDiagnostics, type LanProbeDiagnostics } from "./lan-permission";
import { refreshWifiInterface } from "./wifi-interface";
import {
  loadTrustedWifiDevices,
  rememberTrustedWifiEndpoint,
  type TrustedWifiDevice,
} from "./trusted-wifi-store";

export interface LanScanOptions {
  isCancelled?: () => boolean;
  /** Stop as soon as this device answers; omit to list everything reachable. */
  match?: (device: LanDevice) => boolean;
  /** Filled in as probes run, so callers can explain a silent network. */
  diagnostics?: LanProbeDiagnostics;
}

export interface DiscoveredLanDevice {
  device: LanDevice;
  deviceId: string;
  alias: string | null;
  trusted: boolean;
}

export interface TrustedPresence {
  device: TrustedWifiDevice;
  reachableAt: string | null;
}

/**
 * Finds one device on the LAN, cheapest path first.
 *
 * Tier one probes the addresses already known for trusted devices, which is a
 * single round trip and covers every case where the DHCP lease held. Tier two
 * falls back to an ordered sweep of the phone's own subnet. Desktop reaches the
 * same outcome with a 32-way fan-out; the mini program trades fan-out for order.
 */
export async function findLanDevice(options: LanScanOptions = {}): Promise<LanDevice | null> {
  const match = options.match ?? (() => true);
  const isCancelled = options.isCancelled ?? (() => false);
  const { diagnostics } = options;
  await refreshWifiInterface();

  const remembered = await rememberedEndpoints();
  for (const { host, port } of remembered) {
    if (isCancelled()) return null;
    const device = await probeLanDevice(host, port, { diagnostics }).catch(() => null);
    if (device && match(device)) return device;
  }
  if (isCancelled()) return null;

  const rememberedHosts = remembered.map(({ host }) => host);
  const candidates = await sweepCandidates(rememberedHosts, rememberedHosts);
  return runBoundedProbes(
    candidates,
    async (host) => {
      const device = await probeLanDevice(host, DEVICE_TCP_PORT, { diagnostics });
      return device && match(device) ? device : null;
    },
    { isCancelled },
  );
}

/**
 * Lists every device answering on the LAN, with the trust state of each.
 *
 * Mirrors desktop `wifi_scan_lan`: a device provisioned from another phone is
 * still reachable here, so it can be adopted with its PIN instead of forcing a
 * disruptive re-provision.
 */
export async function scanLanDevices(
  isCancelled: () => boolean = () => false,
  diagnostics: LanProbeDiagnostics = createLanProbeDiagnostics(),
  activeWifiEndpoints: readonly string[] = [],
): Promise<DiscoveredLanDevice[]> {
  await refreshWifiInterface();
  const trusted = await loadTrustedWifiDevices().catch(() => [] as TrustedWifiDevice[]);
  const discovered = new Map<string, DiscoveredLanDevice>();

  const candidates = await sweepCandidates(
    trusted.map((device) => endpointParts(device.endpoint).host),
    activeWifiEndpoints.map((endpoint) => endpointParts(endpoint).host),
  );
  // Never early-exit: the caller wants the whole list, so the probe callback
  // records answers and always reports "keep going".
  await runBoundedProbes(
    candidates,
    async (host) => {
      const device = await probeLanDevice(host, DEVICE_TCP_PORT, { diagnostics });
      if (device) {
        const deviceId = lanDeviceId(device);
        const record = trustedRecordForLanDevice(device, trusted);
        discovered.set(deviceId, {
          device,
          deviceId,
          alias: record?.alias ?? null,
          trusted: record !== undefined,
        });
      }
      return null;
    },
    { isCancelled },
  );

  await Promise.all(
    [...discovered.values()]
      .filter((entry) => {
        const record = trustedRecordForLanDevice(entry.device, trusted);
        return record !== undefined && record.endpoint !== entry.device.endpoint;
      })
      .map((entry) =>
        rememberTrustedWifiEndpoint(
          trustedRecordForLanDevice(entry.device, trusted)!.deviceId,
          entry.device.endpoint,
        ).catch(() => undefined),
      ),
  );

  return [...discovered.values()].sort((left, right) =>
    left.deviceId.localeCompare(right.deviceId),
  );
}

/** Resolves the current address of one trusted device, updating the store on a move. */
export async function locateTrustedDevice(
  device: TrustedWifiDevice,
  isCancelled: () => boolean = () => false,
  diagnostics?: LanProbeDiagnostics,
): Promise<LanDevice | null> {
  const found = await findLanDevice({
    isCancelled,
    diagnostics,
    match: (candidate) => trustedWifiDeviceMatchesLanProbe(device, candidate),
  });
  if (found && device.productNumber !== null && found.endpoint !== device.endpoint) {
    await rememberTrustedWifiEndpoint(device.deviceId, found.endpoint).catch(() => undefined);
  }
  return found;
}

/** Reports which trusted devices answer right now, for the device list. */
export async function scanTrustedPresence(
  isCancelled: () => boolean = () => false,
  diagnostics: LanProbeDiagnostics = createLanProbeDiagnostics(),
  activeWifiEndpoints: readonly string[] = [],
): Promise<TrustedPresence[]> {
  const devices = await loadTrustedWifiDevices();
  if (devices.length === 0) return [];
  const discovered = await scanLanDevices(isCancelled, diagnostics, activeWifiEndpoints);
  return devices.map((device) => ({
    device,
    reachableAt: activeWifiEndpoints.includes(device.endpoint)
      ? device.endpoint
      : device.productNumber === null
        ? null
        : discovered.find((entry) =>
            trustedWifiDeviceMatchesLanProbe(device, entry.device),
          )?.device.endpoint ?? null,
  }));
}

/**
 * Builds the ordered address list, failing loudly when the phone has no usable
 * subnet instead of reporting an instant, unexplained "nothing found".
 */
async function sweepCandidates(
  preferred: readonly string[],
  exclude: readonly string[] = [],
): Promise<string[]> {
  const local = await loadLocalAddress();
  if (!local.localip) {
    throw new LanUnavailableError("无法获取当前网络信息，请确认手机已连接 Wi-Fi 后重试");
  }
  const candidates = lanDiscoveryCandidates(local.localip, local.netmask, { preferred, exclude });
  if (candidates.length === 0) {
    throw new LanUnavailableError("当前网络不支持局域网设备发现，请让手机与设备接入同一个常规 Wi-Fi");
  }
  return candidates;
}

/**
 * Identity of a probed device.
 *
 * Product number is the stable identity. An unnumbered device remains visible
 * under its endpoint, but that endpoint never grants trust.
 */
export function lanDeviceId(device: LanDevice): string {
  return trustedDeviceId(device.productNumber, device.endpoint) ?? device.endpoint;
}

export function trustedRecordForLanDevice(
  device: LanDevice,
  trusted: readonly TrustedWifiDevice[],
): TrustedWifiDevice | undefined {
  const productNumber = device.productNumber?.trim();
  if (!productNumber) return undefined;
  return trusted.find(
    (record) =>
      record.productNumber?.trim() === productNumber ||
      record.deviceId === productNumber,
  );
}

export function trustedWifiDeviceMatchesLanProbe(
  trusted: TrustedWifiDevice,
  device: LanDevice,
): boolean {
  const expectedProductNumber = trusted.productNumber?.trim();
  if (expectedProductNumber) {
    return device.productNumber?.trim() === expectedProductNumber;
  }
  return false;
}

async function rememberedEndpoints(): Promise<Array<{ host: string; port: number }>> {
  const devices = await loadTrustedWifiDevices().catch(() => [] as TrustedWifiDevice[]);
  const seen = new Set<string>();
  return devices
    .map((device) => endpointParts(device.endpoint))
    .filter((endpoint) => {
      const key = `${endpoint.host}:${endpoint.port}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function endpointParts(endpoint: string): { host: string; port: number } {
  const separator = endpoint.lastIndexOf(":");
  if (separator < 0) return { host: endpoint, port: DEVICE_TCP_PORT };
  const port = Number(endpoint.slice(separator + 1));
  return {
    host: endpoint.slice(0, separator),
    port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEVICE_TCP_PORT,
  };
}
