/**
 * Names a device from what it advertises, so every list titles the same device
 * the same way. Ported from desktop `src/lib/device-identification.ts`; the mini
 * program is zh-CN only, so the locale argument has no counterpart here.
 */
export type DeviceType = "cpr" | "unknown";

export interface DevicePresentation {
  type: DeviceType;
  displayName: string;
}

export const CPR_MODEL_NAME = "TS-3003E";

export function identifyDevice(advertisedName: string): DevicePresentation {
  if (advertisedName.trim().toUpperCase().startsWith(CPR_MODEL_NAME)) {
    return { type: "cpr", displayName: "心肺复苏机" };
  }
  return { type: "unknown", displayName: "未知型号" };
}

/** The list icon that goes with a device type. */
export function deviceTypeIcon(type: DeviceType): "cpr-device" | "devices" {
  return type === "cpr" ? "cpr-device" : "devices";
}
