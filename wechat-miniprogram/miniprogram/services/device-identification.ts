import { injectionModel } from "../protocol/injection-protocol";
/**
 * Names a device from what it advertises, so every list titles the same device
 * the same way. Ported from desktop `src/lib/device-identification.ts`; the mini
 * program is zh-CN only, so the locale argument has no counterpart here.
 */
export type DeviceType = "cpr" | "infusionPump" | "injectionPump" | "unknown";

export interface DevicePresentation {
  type: DeviceType;
  displayName: string;
}

/**
 * Extracts the configured CPR variant from a transport identity.
 * @param name Advertised model, optionally followed by a serial or transport suffix.
 * @returns The uppercase A–E model, or null when the identity has no supported variant.
 */
export function cprModelName(name: string): string | null {
  return /^TS-3003[A-E](?=$|[0-9]{8}(?:$|-)|-)/.exec(name.trim().toUpperCase())?.[0] ?? null;
}
export const CPR_PROFILE_ID = 1;
export const INFUSION_PUMP_PROFILE_ID = 2;
export const INJECTION_PUMP_PROFILE_ID = 3;
export const injectionPumpModelName = (name: string): string | null => injectionModel(name)?.model ?? null;
export const INFUSION_PUMP_MODELS = ["TS-1003AH", "TS-1003BH", "TS-1003A", "TS-1003B"] as const;

export function infusionPumpModelName(advertisedName: string): string | null {
  const normalized = advertisedName.trim().toUpperCase();
  return INFUSION_PUMP_MODELS.find((model) => normalized.startsWith(model)) ?? null;
}

export function infusionPumpDisplayModel(
  productNumber: string | null | undefined,
  advertisedName: string,
  fallback = "输液泵",
): string {
  const identity = productNumber?.trim() || advertisedName;
  return infusionPumpModelName(identity) ?? fallback;
}

export function identifyDevice(
  advertisedName: string,
  profileId?: number | null,
): DevicePresentation {
  const model = injectionModel(advertisedName);
  if (profileId === INJECTION_PUMP_PROFILE_ID || model) {
    return { type: "injectionPump", displayName: "微量注射泵" };
  }
  if (
    profileId === CPR_PROFILE_ID ||
    cprModelName(advertisedName)
  ) {
    return { type: "cpr", displayName: "心肺复苏机" };
  }
  if (
    profileId === INFUSION_PUMP_PROFILE_ID ||
    infusionPumpModelName(advertisedName)
  ) {
    return { type: "infusionPump", displayName: "输液泵" };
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
  const cprModel = cprModelName(advertisedName);
  if (cprModel) return cprModel;
  if (profileId === CPR_PROFILE_ID) return "TS-3003";
  return injectionPumpModelName(advertisedName) ?? infusionPumpModelName(advertisedName) ?? advertisedName.trim();
}

/** The list icon that goes with a device type. */
export function deviceTypeIcon(type: DeviceType): "cpr-device" | "infusion-pump" | "injection-pump" | "devices" {
  if (type === "cpr") return "cpr-device";
  if (type === "injectionPump") return "injection-pump";
  if (type === "infusionPump") return "infusion-pump";
  return "devices";
}
