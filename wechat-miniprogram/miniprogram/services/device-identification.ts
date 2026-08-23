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
export const CPR_PROFILE_ID = 1;

export function identifyDevice(
  advertisedName: string,
  profileId?: number | null,
): DevicePresentation {
  if (
    profileId === CPR_PROFILE_ID ||
    advertisedName.trim().toUpperCase().startsWith(CPR_MODEL_NAME)
  ) {
    return { type: "cpr", displayName: "心肺复苏机" };
  }
  return { type: "unknown", displayName: "未知型号" };
}

export function defaultDeviceAlias(
  advertisedName: string,
  savedAlias?: string | null,
  profileId?: number | null,
): string {
  if (savedAlias?.trim()) return savedAlias;
  const presentation = identifyDevice(advertisedName, profileId);
  return presentation.type === "unknown"
    ? advertisedName.trim()
    : presentation.displayName;
}

/** Keeps a transport endpoint out of the persisted, user-facing model name. */
export function canonicalDeviceName(
  advertisedName: string,
  profileId?: number | null,
): string {
  return profileId === CPR_PROFILE_ID
    ? CPR_MODEL_NAME
    : advertisedName.trim();
}

/** The list icon that goes with a device type. */
export function deviceTypeIcon(type: DeviceType): "cpr-device" | "devices" {
  return type === "cpr" ? "cpr-device" : "devices";
}
