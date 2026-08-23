import { describe, expect, test } from "bun:test";
import {
  coalesceTrustedWifiDevices,
  upsertTrustedWifiDevice,
} from "../src/lib/trusted-wifi-device-list";
import type { TrustedWifiDevice } from "../src/lib/types";

function record(
  deviceId: string,
  advertisedName: string,
  alias: string,
  lastConnectedAt: string,
  profileId: number | null = null,
): TrustedWifiDevice {
  return {
    deviceId,
    advertisedName,
    alias,
    endpoint: "172.20.10.3:18080",
    productNumber: null,
    profileId,
    lastConnectedAt,
    trusted: true,
  };
}

describe("trusted WiFi device list", () => {
  test("coalesces legacy model and endpoint identities for one unnumbered device", () => {
    const devices = coalesceTrustedWifiDevices([
      record(
        "172.20.10.3:18080",
        "172.20.10.3:18080",
        "172.20.10.3:18080",
        "2026-08-22T08:36:48.451Z",
      ),
      record(
        "TS-3003E",
        "TS-3003E",
        "未编号设备",
        "2026-08-22T07:51:08.289Z",
        1,
      ),
    ]);

    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      deviceId: "TS-3003E",
      advertisedName: "TS-3003E",
      alias: "未编号设备",
      profileId: 1,
      lastConnectedAt: "2026-08-22T08:36:48.451Z",
    });
  });

  test("upserts a newly trusted LAN device into the visible list", () => {
    const trusted = record(
      "172.20.10.3:18080",
      "TS-3003E",
      "训练室",
      "2026-08-23T00:00:00.000Z",
      1,
    );

    expect(upsertTrustedWifiDevice([], trusted)).toEqual([trusted]);
  });
});
