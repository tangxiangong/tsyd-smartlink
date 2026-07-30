export type WifiProvisionMethod = "ble" | "softap" | "smartconfig";

export const wifiProvisionMethods = [
  { id: "ble", implemented: true },
  { id: "softap", implemented: false },
  { id: "smartconfig", implemented: false },
] as const satisfies readonly {
  id: WifiProvisionMethod;
  implemented: boolean;
}[];

export function isWifiProvisionMethodImplemented(
  method: WifiProvisionMethod,
): boolean {
  return wifiProvisionMethods.find((candidate) => candidate.id === method)
    ?.implemented ?? false;
}
