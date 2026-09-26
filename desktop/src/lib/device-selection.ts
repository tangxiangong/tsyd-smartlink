import type { ConnectionKind } from "./types";

/**
 * Whether picking a device from the scan list must open the pairing dialog.
 *
 * Only a Bluetooth pairing may quick-connect on stored trust. WiFi onboarding
 * always needs the dialog: it collects the alias, the target network and the
 * PIN, and the whole provisioning run starts from its submit handler. Skipping
 * it on Bluetooth trust opens a bare BLE link that never provisions and never
 * reaches telemetry, while also claiming Bluetooth trust for a WiFi attempt.
 */
export function requiresPairingDialog(
  connectionKind: ConnectionKind,
  device: { trusted: boolean },
): boolean {
  return connectionKind === "wifi" || !device.trusted;
}

/**
 * A trusted Bluetooth recovery already has a persisted alias. If the operating
 * system credential vault lost only the PIN, do not make the user rename the
 * device while repairing that credential.
 */
export function pairingDialogRequiresAlias(
  connectionKind: ConnectionKind,
  device: { trusted: boolean } | null,
  isLanDevice = false,
): boolean {
  return isLanDevice || connectionKind === "wifi" || !device?.trusted;
}

/**
 * Which scan list the connection page shows, or null when it shows none that
 * auto-scans. Bluetooth discovery is a local radio scan, cheap enough to run on
 * open so the list is never a stale cache from app start. SoftAP scanning needs
 * the OS location permission and a LAN sweep is a whole-subnet fan-out, so both
 * of those stay behind their explicit buttons.
 */
export function autoScannedList(
  connectionKind: ConnectionKind,
  wifiProvisionMethod: "ble" | "softap",
): "bluetooth" | null {
  if (connectionKind === "serial" || (connectionKind === "wifi" && wifiProvisionMethod === "softap")) return null;
  return "bluetooth";
}
