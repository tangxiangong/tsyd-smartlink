import {
  deriveSoftApIdentity,
} from "./softap-identity";
import {
  cancelSoftApOnboarding,
  provisionWifiOverSoftAp,
  type SoftApOnboardingPhase,
} from "../transports/softap-onboarding";

export type WifiOnboardingMethod = "ble" | "softap";

export interface WifiOnboardingHandoff {
  method: WifiOnboardingMethod;
  endpoint: { host: string; port: number };
  deviceDisplayName: string;
  advertisedName: string;
  targetSsid: string;
  networkRecovery: "restored" | "manualRequired";
}

export async function startSoftApOnboarding(
  productSuffix: string,
  targetSsid: string,
  targetPassword: string,
  onPhase?: (phase: SoftApOnboardingPhase) => void,
): Promise<WifiOnboardingHandoff> {
  const identity = deriveSoftApIdentity(productSuffix);
  const endpoint = await provisionWifiOverSoftAp(
    identity.ssid,
    identity.password,
    targetSsid,
    targetPassword,
    onPhase,
  );
  let restored = false;
  try {
    await wx.connectWifi({ SSID: targetSsid, password: targetPassword });
    restored = await isWifiConnectedTo(targetSsid);
  } catch {
    restored = false;
  }
  return {
    method: "softap",
    endpoint,
    deviceDisplayName: identity.displayName,
    advertisedName: identity.displayName,
    targetSsid,
    networkRecovery: restored ? "restored" : "manualRequired",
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
