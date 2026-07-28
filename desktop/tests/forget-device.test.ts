import { describe, expect, test } from "bun:test";
import { forgetTrustedDeviceConnections } from "../src/lib/forget-device";

describe("forgetTrustedDeviceConnections", () => {
  test("forgets an offline trusted device without requiring an active session", async () => {
    const forgotten: string[] = [];

    await forgetTrustedDeviceConnections("ble-1", [], {
      disconnectWifiDevice: async () => {},
      forgetBleDevice: async (trustedDeviceId) => {
        forgotten.push(trustedDeviceId);
      },
    });

    expect(forgotten).toEqual(["ble-1"]);
  });

  test("disconnects only WiFi sessions associated with the forgotten device", async () => {
    const disconnected: string[] = [];

    await forgetTrustedDeviceConnections(
      "ble-1",
      [
        {
          profile: {
            transport: "wifi",
            address: "10.0.0.2:9000",
            trustedDeviceId: "ble-1",
          },
        },
        {
          profile: {
            transport: "wifi",
            address: "10.0.0.3:9000",
            trustedDeviceId: "ble-2",
          },
        },
      ],
      {
        disconnectWifiDevice: async (endpoint) => {
          disconnected.push(endpoint);
        },
        forgetBleDevice: async () => {},
      },
    );

    expect(disconnected).toEqual(["10.0.0.2:9000"]);
  });

  test("continues forgetting and reports every cleanup failure", async () => {
    const calls: string[] = [];

    const result = forgetTrustedDeviceConnections(
      "ble-1",
      [
        {
          profile: {
            transport: "wifi",
            address: "10.0.0.2:9000",
            trustedDeviceId: "ble-1",
          },
        },
      ],
      {
        disconnectWifiDevice: async () => {
          calls.push("disconnect");
          throw new Error("WiFi 断开失败");
        },
        forgetBleDevice: async () => {
          calls.push("forget");
          throw new Error("凭据删除失败");
        },
      },
    );

    await expect(result).rejects.toThrow("WiFi 断开失败；凭据删除失败");
    expect(calls).toEqual(["disconnect", "forget"]);
  });
});
