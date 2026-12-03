import type { DeviceProfile } from "./types";

export function logExportDeviceKey(profile: DeviceProfile): string {
  const productNumber = profile.productNumber?.trim();
  return productNumber
    ? `product:${productNumber}`
    : ["endpoint", profile.profileId, profile.transport, profile.address.trim()].join(":");
}

/**
 * Computes the visible progress without reporting completion before the file exists.
 * @param scanned Records scanned so far, including progress within the current batch.
 * @param total Estimated number of records before filtering.
 * @param finished Whether the task has published a finished export.
 * @returns The percentage, or null while the total is unknown and the export is unfinished.
 */
export function logExportProgressPercent(scanned: number, total: number, finished: boolean): number | null {
  if (finished) return 100;
  return total > 0 ? Math.min(99, Math.round((scanned / total) * 100)) : null;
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
