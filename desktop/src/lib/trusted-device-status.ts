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
