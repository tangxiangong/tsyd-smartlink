import { LegacyStorage } from "tsyd-smartlink/native";
import {
  loadStoredLogExportCheckpoint, logExportCheckpointStorageKey, logExportDeviceKey, serializeLogExportCheckpoint,
} from "./lib/log-export-checkpoint";
import { loadNotificationSettings, notificationSettingsKey } from "./lib/notification-settings";
import { localeKey } from "./preferences";

export async function migrateLegacyStorage() {
  const saved = await LegacyStorage.readCommitted();
  if (saved !== null) return new Map(saved.map(({ key, value }) => [key, value]));
  const entries = [];
  for (const { key, value } of await LegacyStorage.read()) {
    if (key === "tsyd-smartlink-locale") {
      if (value === "zh-CN" || value === "en") entries.push({ key: localeKey, value });
    } else if (key === notificationSettingsKey) {
      const notifications = loadNotificationSettings({ getItem: () => value });
      entries.push({ key, value: JSON.stringify(notifications) });
    } else {
      const checkpoint = loadStoredLogExportCheckpoint(key, value);
      if (checkpoint && logExportDeviceKey(checkpoint.context) === checkpoint.deviceKey) {
        entries.push({
          key: logExportCheckpointStorageKey(checkpoint.deviceKey),
          value: serializeLogExportCheckpoint({ ...checkpoint, overwrite: undefined }),
        });
      }
    }
  }
  const committed = await LegacyStorage.commit(entries);
  return new Map(committed.map(({ key, value }) => [key, value]));
}
