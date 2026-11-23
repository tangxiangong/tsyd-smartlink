import type { MachineLog } from "./types";

export const notificationDeviceTypes = ["cpr", "infusion", "injection"] as const;
export type NotificationDeviceType = typeof notificationDeviceTypes[number];
export type NotificationLevel = "warning" | "fault";
export type NotificationSettings = Record<NotificationDeviceType, Record<NotificationLevel, boolean>>;

export const notificationSettingsKey = "tsyd-smartlink.notification-settings.v1";
type SettingsStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function defaultNotificationSettings(): NotificationSettings {
  return {
    cpr: { warning: true, fault: true },
    infusion: { warning: true, fault: true },
    injection: { warning: true, fault: true },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function loadNotificationSettings(storage: Pick<SettingsStorage, "getItem">): NotificationSettings {
  const settings = defaultNotificationSettings();
  try {
    const raw = storage.getItem(notificationSettingsKey);
    const stored: unknown = raw ? JSON.parse(raw) : null;
    if (!isRecord(stored)) return settings;
    for (const device of notificationDeviceTypes) {
      const levels = stored[device];
      if (!isRecord(levels)) continue;
      for (const level of ["warning", "fault"] as const) {
        if (typeof levels[level] === "boolean") settings[device][level] = levels[level];
      }
    }
  } catch {
    // Missing, damaged or unavailable storage keeps all notifications enabled.
  }
  return settings;
}

export function saveNotificationSettings(settings: NotificationSettings, storage: SettingsStorage): void {
  storage.setItem(notificationSettingsKey, JSON.stringify(settings));
}

export function systemNotificationEnabled(
  settings: NotificationSettings,
  profileId: number,
  level: MachineLog["level"],
): boolean {
  if (level !== "WARN" && level !== "ERROR") return false;
  const device = profileId === 1 ? "cpr" : profileId === 2 ? "infusion" : profileId === 3 ? "injection" : null;
  // Unrecognized profiles retain the previous notification behavior.
  return device === null || settings[device][level === "WARN" ? "warning" : "fault"];
}
