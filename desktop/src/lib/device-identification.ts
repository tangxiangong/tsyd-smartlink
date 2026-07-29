import type { Locale } from "./i18n";

export type DeviceType = "cpr" | "unknown";

export type DevicePresentation = {
  type: DeviceType;
  displayName: string;
};

export const CPR_MODEL_NAME = "TS-3003E";

export function identifyDevice(
  advertisedName: string,
  locale: Locale,
): DevicePresentation {
  if (advertisedName.trim().toUpperCase().startsWith(CPR_MODEL_NAME)) {
    return {
      type: "cpr",
      displayName: locale === "zh-CN" ? "心肺复苏机" : "CPR Device",
    };
  }

  return {
    type: "unknown",
    displayName: locale === "zh-CN" ? "未知型号" : "Unknown model",
  };
}
