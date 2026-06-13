import { describe, expect, test } from "bun:test";
import type { BleConnectedDevice } from "../src/lib/types";
import { BleStreamStartError, establishBleTelemetrySession, type BleConnectInput } from "../src/lib/ble-client";

const request: BleConnectInput = {
  peripheralId: "ble-1",
  alias: "MCC-CPR",
  advertisedName: "MCC-CPR",
  lastConnectedAt: "2026-06-13T00:00:00.000Z",
};

const connectedDevice: BleConnectedDevice = {
  peripheralId: "ble-1",
  alias: "MCC-CPR",
  advertisedName: "MCC-CPR",
  protocolVersion: 1,
  modelId: 7,
  firmware: "1.0.0",
};

describe("establishBleTelemetrySession", () => {
  test("returns only after the realtime stream starts", async () => {
    const steps: string[] = [];

    const result = await establishBleTelemetrySession(request, {
      connectBleDevice: async (input) => {
        steps.push(`connect:${input.peripheralId}`);
        return connectedDevice;
      },
      startBleStream: async () => {
        steps.push("stream");
      },
    });

    expect(result).toEqual(connectedDevice);
    expect(steps).toEqual(["connect:ble-1", "stream"]);
  });

  test("rejects when stream startup fails after connect", async () => {
    const streamError = new Error("stream unavailable");

    try {
      await establishBleTelemetrySession(request, {
        connectBleDevice: async () => connectedDevice,
        startBleStream: async () => {
          throw streamError;
        },
      });
      throw new Error("expected establishBleTelemetrySession to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(BleStreamStartError);
      expect((error as BleStreamStartError).message).toBe("stream unavailable");
      expect((error as BleStreamStartError).cause).toBe(streamError);
    }
  });
});
