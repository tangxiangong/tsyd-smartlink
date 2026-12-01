import { describe, expect, test } from "bun:test";
import { establishTrustedWifiTelemetrySession } from "../src/lib/wifi-client";
import type { BleStatusEvent, WifiConnectedDevice } from "../src/lib/types";
import { ConnectionAttemptEvents } from "../src/lib/connection-attempt-events";
import { decodeInfusionFrame } from "../src/lib/infusion-protocol";
import { createInfusionPumpModuleState, reduceInfusionPumpState } from "../src/lib/device-modules/infusion-pump-state";
import type { DeviceEvent } from "../src/lib/device-kernel/types";

const connected: WifiConnectedDevice = {
  connectionId: "current",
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
  test("buffers the resolved endpoint status before bootstrap, preserving battery and charging", async () => {
    const events = new ConnectionAttemptEvents<DeviceEvent>();
    const sessionId = `wifi:${connected.endpoint}`;
    let generation = 0;
    const calls: string[] = [];
    const result = await establishTrustedWifiTelemetrySession("old-address:18080", {
      connectTrustedWifiDevice: async () => ({ ...connected, profileId: 2 }),
      startWifiStream: async () => { calls.push("stream"); },
      getWifiStatus: async () => {
        calls.push("status");
        const patch = decodeInfusionFrame({
          sessionId, profileId: 2, opcode: 4, seq: 1,
          // STATUS carries battery voltage: 11850 mV maps to 70%.
          payload: [0, 1, 0, 0, 0, 0, 0x4a, 0x2e, 0, 0, 1],
        });
        expect(patch).not.toBeNull();
        expect(events.capture(sessionId, {
          type: "infusion", payload: patch!, receivedAt: new Date(),
        })).toBe(true);
        return null;
      },
      disconnectWifiDevice: async () => {},
    }, (device) => {
      calls.push("receiver");
      generation = events.begin(`wifi:${device.endpoint}`);
    });

    expect(calls).toEqual(["receiver", "stream", "status"]);
    expect(result.status).toBeNull();
    const pending = events.commit(sessionId, generation);
    expect(pending).toHaveLength(1);
    const state = pending.reduce(
      (current, event) => reduceInfusionPumpState(current, event).state,
      createInfusionPumpModuleState().state,
    );
    const afterSample = reduceInfusionPumpState(state, {
      type: "infusion", payload: { generation: 1, flowRateMlPerHour: 60 }, receivedAt: new Date(),
    }).state as { telemetry: { batteryPercent: number; chargeState: string } };
    expect(afterSample.telemetry.batteryPercent).toBe(70);
    expect(afterSample.telemetry.chargeState).toBe("charging");
  });

  test("cleans up the transport if receiver preparation fails", async () => {
    const calls: string[] = [];
    await expect(establishTrustedWifiTelemetrySession("saved-device", {
      connectTrustedWifiDevice: async () => connected,
      startWifiStream: async () => { calls.push("stream"); },
      getWifiStatus: async () => status,
      disconnectWifiDevice: async () => { calls.push("disconnect"); },
    }, () => { throw new Error("receiver unavailable"); })).rejects.toThrow("receiver unavailable");
    expect(calls).toEqual(["disconnect"]);
  });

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
