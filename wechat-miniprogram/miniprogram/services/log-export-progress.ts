import type { DeviceProfile } from "./types";

export function logExportDeviceKey(profile: DeviceProfile): string {
  const productNumber = profile.productNumber?.trim();
  return productNumber
    ? `product:${productNumber}`
    : ["endpoint", profile.profileId, profile.transport, profile.address.trim()].join(":");
}

export function estimateLogExportRemainingSeconds(
  scanned: number,
  total: number,
  activeElapsedMs: number,
): number | null {
  if (scanned <= 0 || total <= 0 || activeElapsedMs <= 0) return null;
  const remaining = Math.max(0, total - scanned);
  if (remaining === 0) return 0;
  const recordsPerSecond = scanned / (activeElapsedMs / 1_000);
  return recordsPerSecond > 0 && Number.isFinite(recordsPerSecond)
    ? Math.max(1, Math.ceil(remaining / recordsPerSecond))
    : null;
}
