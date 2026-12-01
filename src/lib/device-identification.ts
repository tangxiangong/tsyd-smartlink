import { injectionModel } from "./injection-protocol";
import type { Locale } from "./i18n";

export type DeviceType = "cpr" | "infusionPump" | "injectionPump" | "unknown";

export type DevicePresentation = {
  type: DeviceType;
  displayName: string;
};

/**
 * Extracts the configured CPR variant from a transport identity.
 * @param name Advertised model, optionally followed by a serial or transport suffix.
 * @returns The uppercase A–E model, or null when the identity has no supported variant.
 */
function cprModelName(name: string): string | null {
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

export function recognizedDeviceModelName(
  advertisedName: string,
  profileId?: number | null,
): string | null {
  const cprModel = cprModelName(advertisedName);
  if (profileId === CPR_PROFILE_ID || cprModel) return cprModel;
  return injectionPumpModelName(advertisedName) ?? infusionPumpModelName(advertisedName);
}

export function identifyDevice(
  advertisedName: string,
  locale: Locale,
  profileId?: number | null,
): DevicePresentation {
  const model = injectionModel(advertisedName);
  if (profileId === INJECTION_PUMP_PROFILE_ID || model) {
    return { type: "injectionPump", displayName: locale === "zh-CN" ? "微量注射泵" : "Syringe Pump" };
  }
  if (
    profileId === CPR_PROFILE_ID ||
    cprModelName(advertisedName)
  ) {
    return {
      type: "cpr",
      displayName: locale === "zh-CN" ? "心肺复苏机" : "CPR Device",
    };
  }

  if (
    profileId === INFUSION_PUMP_PROFILE_ID ||
    infusionPumpModelName(advertisedName)
  ) {
    return {
      type: "infusionPump",
      displayName: locale === "zh-CN" ? "输液泵" : "Infusion Pump",
    };
  }

  return {
    type: "unknown",
    displayName: locale === "zh-CN" ? "未知型号" : "Unknown model",
  };
}

/**
 * 首次连接时各传输方式共用的设备别名默认值。
 *
 * 已保存的别名始终优先；已识别型号使用本地化产品名，未知型号才回退到链路上报的名称。
 * 这样 BLE 广播、SoftAP SSID 和 LAN 发现不会各自生成不同的默认别名。
 */
export function defaultDeviceAlias(
  advertisedName: string,
  locale: Locale,
  savedAlias?: string | null,
  profileId?: number | null,
): string {
  if (savedAlias?.trim()) return savedAlias;

  const presentation = identifyDevice(advertisedName, locale, profileId);
  return presentation.type === "unknown"
    ? advertisedName.trim()
    : presentation.displayName;
}

/**
 * Name persisted for a transport endpoint that did not report a serial number.
 * An IP address remains the connection hint/device id, never the user-facing
 * model name.
 */
export function canonicalDeviceName(
  advertisedName: string,
  profileId?: number | null,
): string {
  return recognizedDeviceModelName(advertisedName, profileId) ??
    (profileId === CPR_PROFILE_ID ? "TS-3003" : advertisedName.trim());
}
