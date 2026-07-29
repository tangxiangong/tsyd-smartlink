import type { Locale } from "./i18n";

export type DeviceType = "cpr" | "unknown";

export type DevicePresentation = {
  type: DeviceType;
  displayName: string;
};

const cprNamePrefix = "TS-3002";

export function identifyDevice(
  advertisedName: string,
  locale: Locale,
): DevicePresentation {
  if (advertisedName.trim().toUpperCase().startsWith(cprNamePrefix)) {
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
