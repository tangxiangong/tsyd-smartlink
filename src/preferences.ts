import { Storage, computed, effect, locale as appLocale, localeSettings, setColorScheme, signal } from "nsh";
import { setLocale, t as translate } from "nsh/i18n";
import { adaptHostWording, normalizeLocale, type I18nKey, type TranslationValues } from "./lib/i18n";
import {
  defaultNotificationSettings, loadNotificationSettings, notificationSettingsKey,
  type NotificationDeviceType, type NotificationLevel,
} from "./lib/notification-settings";
import type { ThemeMode } from "./lib/types";
import { logError } from "./lib/runtime-log";

export const localeKey = "tsyd-smartlink.locale";
const themeKey = "tsyd-smartlink.theme";
export type Translate = (key: I18nKey, values?: TranslationValues) => string;

export function createPreferences() {
  // 界面默认使用系统首选语言，地区格式只作为回退来源。
  const locale = computed(() => normalizeLocale(localeSettings().languages[0] ?? appLocale()));
  const theme = signal<ThemeMode>("system");
  const notifications = signal(defaultNotificationSettings());
  const notificationSaveFailed = signal(false);
  const t: Translate = (key, values) => adaptHostWording(translate(key, { ...values, locale: locale() }));

  async function initialize(imported?: ReadonlyMap<string, string>) {
    const [savedLocale, savedTheme, storedNotifications] = await Promise.all(
      [localeKey, themeKey, notificationSettingsKey].map(async key => (await Storage.getItem(key)) ?? imported?.get(key) ?? null),
    );
    setLocale(savedLocale === null ? locale() : normalizeLocale(savedLocale));
    if (savedTheme === "light" || savedTheme === "dark") theme.set(savedTheme);
    notifications.set(loadNotificationSettings({ getItem: () => storedNotifications }));
  }

  function selectLocale(value: string) {
    const next = normalizeLocale(value);
    setLocale(next);
    void Storage.setItem(localeKey, next).catch(error => logError("preferences.language-save-failed", error));
  }
  function selectTheme(value: ThemeMode) {
    theme.set(value);
    void Storage.setItem(themeKey, value).catch(error => logError("preferences.theme-save-failed", error));
  }

  async function changeNotification(device: NotificationDeviceType, level: NotificationLevel, enabled: boolean) {
    const previous = notifications();
    const next = { ...previous, [device]: { ...previous[device], [level]: enabled } };
    notifications.set(next);
    try {
      await Storage.setItem(notificationSettingsKey, JSON.stringify(next));
      notificationSaveFailed.set(false);
    } catch (error) {
      if (notifications() === next) notifications.set(previous);
      logError("notification.settings-save-failed", error);
      notificationSaveFailed.set(true);
    }
  }

  effect(() => setColorScheme(theme()));
  return { locale, t, theme, notifications, notificationSaveFailed, initialize, selectLocale, selectTheme, changeNotification };
}

export type Preferences = ReturnType<typeof createPreferences>;
