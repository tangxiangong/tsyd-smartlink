const LIMITED_BROADCAST = "255.255.255.255";
const DEFAULT_NETMASK = "255.255.255.0";
/** Desktop `supports_directed_broadcast` only trusts prefixes of /30 or shorter. */
const MAX_DIRECTED_PREFIX_LENGTH = 30;

export interface LocalAddressResult {
  localip?: string;
  netmask?: string;
}

/**
 * Picks the UDP targets used to discover the SoftAP provisioning result,
 * mirroring the interface filter in desktop `network_interfaces.rs`.
 */
export function resolveBroadcastAddresses(localip?: string, netmask?: string): string[] {
  const address = parseIpv4(localip);
  const mask = parseIpv4(netmask) ?? parseIpv4(DEFAULT_NETMASK);
  if (!address || !mask) return [LIMITED_BROADCAST];

  const prefixLength = prefixLengthOf(mask);
  if (prefixLength === null || prefixLength > MAX_DIRECTED_PREFIX_LENGTH) return [LIMITED_BROADCAST];
  if (address[0] === 169 && address[1] === 254) return [LIMITED_BROADCAST];

  const directed = address.map((octet, index) => (octet & mask[index]) | (~mask[index] & 0xff));
  const directedText = directed.join(".");
  if (directedText === LIMITED_BROADCAST || directedText === address.join(".")) {
    return [LIMITED_BROADCAST];
  }
  return [directedText, LIMITED_BROADCAST];
}

export async function loadLocalAddress(): Promise<LocalAddressResult> {
  try {
    // This WeChat API is callback-only, unlike startWifi/getConnectedWifi.
    const local = await new Promise<LocalAddressResult>((resolve, reject) => {
      (wx as unknown as {
        getLocalIPAddress(options: {
          success: (result: LocalAddressResult) => void;
          fail: (error: unknown) => void;
        }): void;
      }).getLocalIPAddress({ success: resolve, fail: reject });
    });
    return { localip: local?.localip, netmask: local?.netmask };
  } catch {
    // Base libraries older than 2.20.1 have no local address API at all.
    return {};
  }
}

export async function loadBroadcastAddresses(): Promise<string[]> {
  const local = await loadLocalAddress();
  return resolveBroadcastAddresses(local.localip, local.netmask);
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

function prefixLengthOf(mask: number[]): number | null {
  const value = mask.reduce((accumulator, octet) => accumulator * 256 + octet, 0);
  const ones = 32 - Math.log2(0x1_0000_0000 - value || 0x1_0000_0000);
  const prefixLength = value === 0 ? 0 : ones;
  return Number.isInteger(prefixLength) ? prefixLength : null;
}
