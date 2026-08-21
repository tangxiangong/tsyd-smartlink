import { invoke } from "@tauri-apps/api/core";
import type { ConnectionKind } from "./types";

/**
 * What the host machine itself can do, independent of any device.
 *
 * `null` means the probe timed out or failed, which is not the same as "no
 * adapter": a slow Bluetooth stack must never lock the user out of a radio the
 * machine actually has. Every helper below therefore treats `null` as usable
 * and only acts on a probe that positively ruled an adapter out.
 */
export type HostLinkCapabilities = {
  bluetoothAdapterAvailable: boolean | null;
  wifiAdapterAvailable: boolean | null;
};

export type HostCapabilitiesInvoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export const unknownHostLinkCapabilities: HostLinkCapabilities = {
  bluetoothAdapterAvailable: null,
  wifiAdapterAvailable: null,
};

export async function probeHostLinkCapabilities(
  invokeCommand: HostCapabilitiesInvoke = invoke as HostCapabilitiesInvoke,
): Promise<HostLinkCapabilities> {
  try {
    return await invokeCommand<HostLinkCapabilities>("host_link_capabilities");
  } catch {
    return unknownHostLinkCapabilities;
  }
}

/** Whether the Bluetooth tab can be entered at all. */
export function bluetoothKindAvailable(
  capabilities: HostLinkCapabilities | null,
): boolean {
  return capabilities?.bluetoothAdapterAvailable !== false;
}

/**
 * Whether to warn that the host has no Wi-Fi radio. Deliberately not a reason
 * to disable the Wi-Fi tab: `wifi_scan_lan` sweeps every IPv4 interface, so a
 * wired machine still reaches devices already on the LAN. Only the SoftAP and
 * Bluetooth provisioning methods need the radio, and those carry their own
 * capability flags.
 */
export function hostWifiAdapterMissing(
  capabilities: HostLinkCapabilities | null,
): boolean {
  return capabilities?.wifiAdapterAvailable === false;
}

/**
 * The kind to switch to when the current selection cannot be used, or null to
 * keep it. Bluetooth is the default selection, so a machine without the radio
 * would otherwise open on a tab that can only ever show an empty list.
 */
export function fallbackConnectionKind(
  connectionKind: ConnectionKind,
  capabilities: HostLinkCapabilities | null,
): ConnectionKind | null {
  if (connectionKind !== "bluetooth" || bluetoothKindAvailable(capabilities)) {
    return null;
  }
  return "wifi";
}
