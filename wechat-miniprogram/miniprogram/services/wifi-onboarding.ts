import { injectionModel } from "../protocol/injection-protocol";
import { parseSoftApIdentity } from "./softap-identity";
import { infusionPumpModelName } from "./device-identification";
import {
  cancelSoftApOnboarding,
  provisionWifiOverSoftAp,
  type SoftApOnboardingPhase,
} from "../transports/softap-onboarding";

export type WifiOnboardingMethod = "ble" | "softap";

/** Everything the telemetry link needs, independent of how the device was found. */
export interface WifiSessionRequest {
  endpoint: { host: string; port: number };
  /** Explicit identity for an unnumbered LAN device; never grants trust by itself. */
  deviceId?: string;
  deviceDisplayName: string;
  advertisedName: string;
  profileId?: number;
  /** Shared device credential; the telemetry link authenticates with it too. */
  pairingPin: string;
  /** Persist the device identity and PIN only after explicit user consent. */
  rememberTrust: boolean;
}

export interface WifiOnboardingHandoff extends WifiSessionRequest {
  method: WifiOnboardingMethod;
  targetSsid: string;
  networkRecovery: "restored" | "manualRequired";
}

export async function startSoftApOnboarding(
  setupSsid: string,
  pairingPin: string,
  targetSsid: string,
  targetPassword: string,
  onPhase?: (phase: SoftApOnboardingPhase) => void,
  rememberTrust = false,
): Promise<WifiOnboardingHandoff> {
  const identity = parseSoftApIdentity(setupSsid);
  if (!identity) throw new Error("所选热点不是设备配网热点");
  const endpoint = await provisionWifiOverSoftAp({
    setupSsid: identity.ssid,
    setupPassword: identity.password,
    pairingPin,
    targetSsid,
    targetPassword,
    deviceDisplayName: identity.displayName,
    productSuffix: identity.productSuffix,
    onPhase,
  });
  return {
    method: "softap",
    endpoint,
    deviceDisplayName: identity.displayName,
    advertisedName: identity.displayName,
    profileId: injectionModel(identity.displayName) ? 3 : infusionPumpModelName(identity.displayName) ? 2 : 1,
    targetSsid,
    pairingPin,
    rememberTrust,
    // The outcome only reaches the phone over the restored target network, so
    // reaching this point already proves the phone rejoined it.
    networkRecovery: "restored",
  };
}

export async function isWifiConnectedTo(ssid: string): Promise<boolean> {
  try {
    await wx.startWifi();
    const current = await wx.getConnectedWifi({ partialInfo: false });
    return current.wifi?.SSID === ssid;
  } catch {
    return false;
  }
}

export function cancelWifiOnboarding(): void {
  cancelSoftApOnboarding();
}
