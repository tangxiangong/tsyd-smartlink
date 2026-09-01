import { describe, expect, test } from "bun:test";
import { establishTrustedWifiTelemetrySession } from "../src/lib/wifi-client";
import type { BleStatusEvent, WifiConnectedDevice } from "../src/lib/types";

const connected: WifiConnectedDevice = {
  endpoint: "192.168.4.44:18080",
  protocolVersion: "1.0",
  profileId: 1,
  firmware: "1.0.0",
  productNumber: "TS-3003E01234567",
};

const status: BleStatusEvent = {
  sessionId: "wifi:192.168.4.44:18080",
  state: "idle",
  mode: "unknown",
  runtimeSeconds: 0,
  batteryPercent: null,
  faultCode: 0,
  chargeState: "notCharging",
};

describe("trusted WiFi telemetry session", () => {
  test("connects by trusted identity before starting the stream", async () => {
    const calls: string[] = [];

    const result = await establishTrustedWifiTelemetrySession(
      "TS-3003E01234567",
      {
        connectTrustedWifiDevice: async (deviceId) => {
          calls.push(`connect:${deviceId}`);
          return connected;
        },
        startWifiStream: async (endpoint) => calls.push(`start:${endpoint}`),
        getWifiStatus: async (endpoint) => {
          calls.push(`status:${endpoint}`);
          return status;
        },
        disconnectWifiDevice: async (endpoint) => calls.push(`disconnect:${endpoint}`),
      },
    );

    expect({ calls, result }).toEqual({
      calls: [
        "connect:TS-3003E01234567",
        "start:192.168.4.44:18080",
        "status:192.168.4.44:18080",
      ],
      result: { connected, status },
    });
  });

  test("disconnects a trusted session when stream startup fails", async () => {
    const disconnected: string[] = [];

    await expect(
      establishTrustedWifiTelemetrySession("TS-3003E01234567", {
        connectTrustedWifiDevice: async () => connected,
        startWifiStream: async () => {
          throw new Error("stream unavailable");
        },
        getWifiStatus: async () => status,
        disconnectWifiDevice: async (endpoint) => disconnected.push(endpoint),
      }),
    ).rejects.toThrow("stream unavailable");

    expect(disconnected).toEqual(["192.168.4.44:18080"]);
  });

  test("accepts a profile 2 status routed through device-frame", async () => {
    const infusionDevice = { ...connected, profileId: 2 };

    const result = await establishTrustedWifiTelemetrySession("TS-1003A01234567", {
      connectTrustedWifiDevice: async () => infusionDevice,
      startWifiStream: async () => {},
      getWifiStatus: async () => null,
      disconnectWifiDevice: async () => {},
    });

    expect(result).toEqual({ connected: infusionDevice, status: null });
  });
});
