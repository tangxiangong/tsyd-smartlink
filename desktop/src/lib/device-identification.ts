import type { Locale } from "./i18n";

export type DeviceType = "cpr" | "unknown";

export type DevicePresentation = {
  type: DeviceType;
  displayName: string;
};

export const CPR_MODEL_NAME = "TS-3003E";
export const CPR_PROFILE_ID = 1;

export function identifyDevice(
  advertisedName: string,
  locale: Locale,
  profileId?: number | null,
): DevicePresentation {
  if (
    profileId === CPR_PROFILE_ID ||
    advertisedName.trim().toUpperCase().startsWith(CPR_MODEL_NAME)
  ) {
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
  return profileId === CPR_PROFILE_ID
    ? CPR_MODEL_NAME
    : advertisedName.trim();
}
