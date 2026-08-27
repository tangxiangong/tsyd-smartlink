import { createDeviceSession, deviceRegistry, type DeviceSession } from "$lib/device-kernel";
import {
  INFUSION_PUMP_DEFAULT_MODEL,
  INFUSION_PUMP_LOCAL_SESSION_ID,
} from "$lib/device-modules/infusion-pump";
import type { Locale } from "$lib/i18n";

function localizedInfusionPumpAlias(locale: Locale) {
  return locale === "zh-CN" ? "输液泵" : "Infusion Pump";
}

export function createInfusionPumpLocalSession(locale: Locale): DeviceSession {
  return createDeviceSession(
    {
      sessionId: INFUSION_PUMP_LOCAL_SESSION_ID,
      transport: "bluetooth",
      address: INFUSION_PUMP_LOCAL_SESSION_ID,
      trustedDeviceId: null,
      alias: localizedInfusionPumpAlias(locale),
      advertisedName: INFUSION_PUMP_DEFAULT_MODEL,
      protocolVersion: "",
      profileId: 0,
      firmware: "",
      productNumber: null,
    },
    deviceRegistry,
  );
}

export function ensureInfusionPumpLocalSession(
  current: DeviceSession | null,
  locale: Locale,
): DeviceSession {
  const alias = localizedInfusionPumpAlias(locale);
  if (current?.profile.sessionId === INFUSION_PUMP_LOCAL_SESSION_ID) {
    if (current.profile.alias === alias) return current;
    return { ...current, profile: { ...current.profile, alias } };
  }
  return createInfusionPumpLocalSession(locale);
}
