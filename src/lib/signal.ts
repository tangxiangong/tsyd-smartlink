import type { SignalStrength } from "./types";

export type SignalLevel = SignalStrength | "unknown";

export function rssiSignal(rssi?: number): SignalLevel {
  if (rssi === undefined) return "unknown";
  if (rssi >= -65) return "strong";
  if (rssi >= -80) return "medium";
  return "weak";
}
