import { LegacyStorage } from "tsyd-smartlink/native";
import { loadStoredLogExportCheckpoint, logExportCheckpointStorageKey, logExportDeviceKey } from "./lib/log-export-checkpoint";
import { loadNotificationSettings, notificationSettingsKey } from "./lib/notification-settings";
import { localeKey } from "./preferences";

export async function migrateLegacyStorage() {
  const saved = await LegacyStorage.read();
  if (saved === null) return;
  const entries = [];
  for (const { key, value } of saved) {
    if (key === "tsyd-smartlink-locale") {
      if (value === "zh-CN" || value === "en") entries.push({ key: localeKey, value });
    } else if (key === notificationSettingsKey) {
      const notifications = loadNotificationSettings({ getItem: () => value });
      entries.push({ key, value: JSON.stringify(notifications) });
    } else {
      const checkpoint = loadStoredLogExportCheckpoint(key, value);
      if (checkpoint && logExportDeviceKey(checkpoint.context) === checkpoint.deviceKey) {
        entries.push({ key: logExportCheckpointStorageKey(checkpoint.deviceKey), value });
      }
    }
  }
  await LegacyStorage.commit(entries);
}
