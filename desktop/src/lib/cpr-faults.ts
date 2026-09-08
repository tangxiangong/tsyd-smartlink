import type { I18nKey } from "$lib/i18n";

type Translate = (key: I18nKey, values?: Record<string, string | number>) => string;

const knownFaults: Record<number, I18nKey> = {
  0x010c: "realtime.alarmPosition",
  0x010d: "realtime.alarmPositionA",
  0x010e: "realtime.alarmPositionB",
  0x010f: "realtime.alarmMotor",
  0x0304: "realtime.alarmLowBattery",
  0x0305: "realtime.alarmBatteryEmpty",
  0x0404: "realtime.alarmCo2Disconnected",
  0x0503: "realtime.alarmWireless",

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

export function cprAlarmLevel(code: number): "WARN" | "ERROR" {
  return [0x010d, 0x010e, 0x0304, 0x0404, 0x0503].includes(code) ? "WARN" : "ERROR";
}
