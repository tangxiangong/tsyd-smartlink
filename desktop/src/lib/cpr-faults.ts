import type { I18nKey } from "$lib/i18n";

type Translate = (key: I18nKey, values?: Record<string, string | number>) => string;

const knownFaults: Record<number, I18nKey> = {
  0x0101: "realtime.faultCompressionHardware",
  0x0601: "realtime.faultSlaveCommOffline",
};

export function describeCprFault(code: number, t: Translate) {
  const titleKey = knownFaults[code];
  return {
    code,
    title: titleKey ? t(titleKey) : t("realtime.faultUnknown"),
    detail: t("realtime.faultDetail"),
  };
}
