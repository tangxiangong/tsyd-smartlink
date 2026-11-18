import { describe, expect, test } from "bun:test";
import {
  bluetoothKindAvailable,
  fallbackConnectionKind,
  hostWifiAdapterMissing,
  probeHostLinkCapabilities,
  unknownHostLinkCapabilities,
  type HostCapabilitiesInvoke,
} from "../src/lib/host-capabilities";

describe("host link capabilities", () => {
  test("probes the backend through the host_link_capabilities command", async () => {
    const calls: Array<{
      command: string;
      args: Record<string, unknown> | undefined;
    }> = [];
    const invoke: HostCapabilitiesInvoke = async (command, args) => {
      calls.push({ command, args });
      return {
        bluetoothAdapterAvailable: false,
        wifiAdapterAvailable: true,
      } as never;
    };

    const capabilities = await probeHostLinkCapabilities(invoke);

    expect(calls).toEqual([
      { command: "host_link_capabilities", args: undefined },
    ]);
    expect(capabilities).toEqual({
      bluetoothAdapterAvailable: false,
      wifiAdapterAvailable: true,
    });
  });

  test("reports every adapter as unknown when the probe itself fails", async () => {
    const invoke: HostCapabilitiesInvoke = async () => {
      throw new Error("command not found");
    };

    expect(await probeHostLinkCapabilities(invoke)).toEqual(
      unknownHostLinkCapabilities,
    );
  });

  test("keeps Bluetooth selectable while the probe result is unknown", () => {
    expect(bluetoothKindAvailable(unknownHostLinkCapabilities)).toBe(true);
    expect(bluetoothKindAvailable(null)).toBe(true);
  });

  test("blocks Bluetooth only on a probe that found no adapter", () => {
    expect(
      bluetoothKindAvailable({
        bluetoothAdapterAvailable: false,
        wifiAdapterAvailable: true,
      }),
    ).toBe(false);
    expect(
      bluetoothKindAvailable({
        bluetoothAdapterAvailable: true,
        wifiAdapterAvailable: false,
      }),
    ).toBe(true);
  });

  test("warns about a missing host Wi-Fi adapter only when one was ruled out", () => {
    expect(
      hostWifiAdapterMissing({
        bluetoothAdapterAvailable: true,
        wifiAdapterAvailable: false,
      }),
    ).toBe(true);
    expect(hostWifiAdapterMissing(unknownHostLinkCapabilities)).toBe(false);
    expect(hostWifiAdapterMissing(null)).toBe(false);
  });

  test("moves the default Bluetooth selection to Wi-Fi when the host has no radio", () => {
    expect(
      fallbackConnectionKind("bluetooth", {
        bluetoothAdapterAvailable: false,
        wifiAdapterAvailable: true,
      }),
    ).toBe("wifi");
  });

  test("still moves to Wi-Fi without a Wi-Fi adapter, because LAN devices stay reachable", () => {
    expect(
      fallbackConnectionKind("bluetooth", {
        bluetoothAdapterAvailable: false,
        wifiAdapterAvailable: false,
      }),
    ).toBe("wifi");
  });

  test("leaves a usable selection alone", () => {
    expect(
      fallbackConnectionKind("bluetooth", {
        bluetoothAdapterAvailable: true,
        wifiAdapterAvailable: false,
      }),
    ).toBe(null);
    expect(
      fallbackConnectionKind("wifi", {
        bluetoothAdapterAvailable: false,
        wifiAdapterAvailable: false,
      }),
    ).toBe(null);
    expect(fallbackConnectionKind("bluetooth", unknownHostLinkCapabilities)).toBe(
      null,
    );
  });
});
