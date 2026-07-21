import type { I18nKey } from "$lib/i18n";

type Translate = (key: I18nKey, values?: Record<string, string | number>) => string;

const knownFaults: Record<number, I18nKey> = {
  0x0101: "realtime.faultCompressionHardware",
  0x0102: "realtime.faultCompressionParameter",
  0x0201: "realtime.faultVentilationHardware",
  0x0301: "realtime.faultLowBattery",
  0x0401: "realtime.faultCo2Hardware",
  0x0601: "realtime.faultSlaveCommOffline",
  0x0603: "realtime.faultSystemHardware",
  0x06ff: "realtime.faultSystemAlarm",
};

export function describeCprFault(code: number, t: Translate) {
  const codeLabel = `0x${code.toString(16).toUpperCase().padStart(4, "0")}`;
  const titleKey = knownFaults[code];
  return {
    code,
    codeLabel,
    title: titleKey ? t(titleKey) : t("realtime.faultUnknown"),
    detail: t("realtime.faultDetail", { code: codeLabel }),
  };
}
