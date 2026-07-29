import { describe, expect, test } from "bun:test";
import type { BleDevice, TrustedBleDevice } from "../src/lib/types";
import { buildTrustedDeviceAvailability } from "../src/lib/trusted-device-status";

const trustedDevices: TrustedBleDevice[] = [
  {
    peripheralId: "offline",
    advertisedName: "TSYD-Offline",
    alias: "离线设备",
    lastConnectedAt: "2026-07-28T08:00:00.000Z",
    trusted: true,
  },
  {
    peripheralId: "online",
    advertisedName: "TSYD-Online",
    alias: "在线设备",
    lastConnectedAt: "2026-07-27T08:00:00.000Z",
    trusted: true,
  },
  {
    peripheralId: "connected",
    advertisedName: "TSYD-Connected",
    alias: "已连接设备",
    lastConnectedAt: "2026-07-26T08:00:00.000Z",
    trusted: true,
  },
];

const scannedDevices: BleDevice[] = [
  {
    peripheralId: "online",
    advertisedName: "TSYD-Online",
    alias: "在线设备",
    rssi: -58,
    lastConnected: false,
    trusted: true,
  },
];

describe("buildTrustedDeviceAvailability", () => {
  test("orders connected, discovered, and offline trusted devices by availability", () => {
    const result = buildTrustedDeviceAvailability(
      trustedDevices,
      scannedDevices,
      new Map([["connected", "ble:connected"]]),
    );

    expect(result.map(({ trustedDevice, presence }) => [
      trustedDevice.peripheralId,
      presence,
    ])).toEqual([
      ["connected", "connected"],
      ["online", "online"],
      ["offline", "offline"],
    ]);
  });

  test("keeps the current session online even when a scan does not rediscover it", () => {
    const [result] = buildTrustedDeviceAvailability(
      [trustedDevices[2]],
      [],
      new Map([["connected", "wifi:192.168.1.20:9000"]]),
    );

    expect(result.presence).toBe("connected");
  });
});
