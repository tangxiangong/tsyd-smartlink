import type { TrustedWifiDevice } from "./types";

function endpointLike(value: string): boolean {
  return /^\[?[0-9a-f:.]+\]?:\d{1,5}$/i.test(value.trim());
}

function presentationScore(device: TrustedWifiDevice): number {
  return (endpointLike(device.advertisedName) ? 0 : 2) +
    (endpointLike(device.alias) ? 0 : 1) +
    (device.profileId === null ? 0 : 1);
}

function sameIdentity(
  left: TrustedWifiDevice,
  right: TrustedWifiDevice,
): boolean {
  if (left.deviceId === right.deviceId) return true;
  return left.productNumber === null &&
    right.productNumber === null &&
    left.endpoint === right.endpoint;
}

/**
 * Coalesces legacy unnumbered records that used both a model name and an IP
 * endpoint as their id. Prefer the record with useful presentation metadata,
 * while retaining the newest connection timestamp.
 */
export function coalesceTrustedWifiDevices(
  devices: readonly TrustedWifiDevice[],
): TrustedWifiDevice[] {
  const result: TrustedWifiDevice[] = [];
  for (const candidate of devices) {
    const index = result.findIndex((device) => sameIdentity(device, candidate));
    if (index < 0) {
      result.push(candidate);
      continue;
    }
    const current = result[index];
    const preferred = presentationScore(candidate) > presentationScore(current)
      ? candidate
      : current;
    result[index] = {
      ...preferred,
      lastConnectedAt:
        candidate.lastConnectedAt > current.lastConnectedAt
          ? candidate.lastConnectedAt
          : current.lastConnectedAt,
    };
  }
  return result;
}

export function upsertTrustedWifiDevice(
  devices: readonly TrustedWifiDevice[],
  device: TrustedWifiDevice,
): TrustedWifiDevice[] {
  return coalesceTrustedWifiDevices([device, ...devices]);
}
