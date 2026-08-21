import type { HostLinkCapabilities } from "./host-capabilities";
import { bluetoothKindAvailable } from "./host-capabilities";
import type { BleDevice, TrustedBleDevice } from "./types";

export type TrustedDevicePresence = "connected" | "online" | "offline";

export type TrustedDeviceAvailability = {
  trustedDevice: TrustedBleDevice;
  scannedDevice: BleDevice | null;
  sessionId: string | null;
  presence: TrustedDevicePresence;
};

const presenceRank: Record<TrustedDevicePresence, number> = {
  connected: 0,
  online: 1,
  offline: 2,
};

export function buildTrustedDeviceAvailability(
  trustedDevices: TrustedBleDevice[],
  scannedDevices: BleDevice[],
  connectedSessions: ReadonlyMap<string, string>,
): TrustedDeviceAvailability[] {
  const scannedById = new Map(
    scannedDevices.map((device) => [device.peripheralId, device]),
  );

  return trustedDevices
    .filter((device) => device.trusted)
    .map((trustedDevice) => {
      const scannedDevice = scannedById.get(trustedDevice.peripheralId) ?? null;
      const sessionId = connectedSessions.get(trustedDevice.peripheralId) ?? null;
      const presence: TrustedDevicePresence = sessionId
        ? "connected"
        : scannedDevice
          ? "online"
          : "offline";
      return { trustedDevice, scannedDevice, sessionId, presence };
    })
    .sort(
      (left, right) =>
        presenceRank[left.presence] - presenceRank[right.presence] ||
        right.trustedDevice.lastConnectedAt.localeCompare(
          left.trustedDevice.lastConnectedAt,
        ),
    );
}

/**
 * Why a trusted Bluetooth device cannot be quick-connected, or null when it
 * can. Without a radio the scan list is empty by construction, so every device
 * would otherwise read as "offline" — blaming a device that may well be sitting
 * powered on next to the user. The host is the one that cannot reach it, and a
 * live session stays openable either way because it no longer needs a scan.
 */
export function trustedBluetoothBlockReason(
  presence: TrustedDevicePresence,
  capabilities: HostLinkCapabilities | null,
): "adapterUnavailable" | "offline" | null {
  if (presence === "connected") return null;
  if (!bluetoothKindAvailable(capabilities)) return "adapterUnavailable";
  return presence === "online" ? null : "offline";
}
