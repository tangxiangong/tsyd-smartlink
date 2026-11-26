import { Storage, batch, effect, locale as appLocale, localeSettings, setColorScheme, signal } from "nsh";
import { setLocale, t as translate } from "nsh/i18n";
import { adaptHostWording, normalizeLocale, type I18nKey, type TranslationValues } from "./lib/i18n";
import {
  defaultNotificationSettings, loadNotificationSettings, notificationSettingsKey,
  type NotificationDeviceType, type NotificationLevel,
} from "./lib/notification-settings";
import type { ThemeMode } from "./lib/types";
import { logError } from "./lib/runtime-log";

const localeKey = "tsyd-smartlink.locale";
const themeKey = "tsyd-smartlink.theme";
export type Translate = (key: I18nKey, values?: TranslationValues) => string;

function createStoredPreference<T extends string>(
  key: string,
  initial: T,
  decode: (stored: string) => T,
  apply: (value: T) => void,
  failureEvent: string,
) {
  const saveFailed = signal(false);
  let confirmed = initial;
  let selection = 0;
  let loading: Promise<void> | undefined;
  let saving = Promise.resolve();

  function initialize() {
    return loading ??= Storage.getItem(key).then(stored => {
      if (stored !== null) confirmed = decode(stored);
      if (selection === 0) apply(confirmed);
    });
  }

  function select(value: T) {
    const request = ++selection;
    batch(() => {
      apply(value);
      saveFailed.set(false);
    });
    saving = saving.then(async () => {
      // Read the stored value before writing so an early change can still roll back.
      await initialize().catch(() => undefined);
      try {
        await Storage.setItem(key, value);
        confirmed = value;
      } catch (error) {
        logError(failureEvent, error);
        if (request === selection) batch(() => {
          apply(confirmed);
          saveFailed.set(true);
        });
      }
    });
  }

  return { initialize, select, saveFailed };
}

export function createPreferences() {
  // 界面默认使用系统首选语言，地区格式只作为回退来源。
  const locale = signal(normalizeLocale(localeSettings().languages[0] ?? appLocale()));
  const theme = signal<ThemeMode>("system");
  const language = createStoredPreference(localeKey, locale(), normalizeLocale, value => {
    setLocale(value);
    locale.set(value);
  }, "preferences.language-save-failed");
  const appearance = createStoredPreference<ThemeMode>(themeKey, "system",
    stored => stored === "light" || stored === "dark" ? stored : "system", theme.set, "preferences.theme-save-failed");
  const notifications = signal(defaultNotificationSettings());
  const notificationSaveFailed = signal(false);
  const t: Translate = (key, values) => adaptHostWording(translate(key, { ...values, locale: locale() }));

  async function initialize() {
    const [, , storedNotifications] = await Promise.all([
      language.initialize(), appearance.initialize(), Storage.getItem(notificationSettingsKey),
    ]);
    notifications.set(loadNotificationSettings({ getItem: () => storedNotifications }));
  }

  function selectLocale(value: string) {
    language.select(normalizeLocale(value));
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
  return {
    locale, t, theme, notifications, notificationSaveFailed, initialize, selectLocale, changeNotification,
    selectTheme: appearance.select, languageSaveFailed: language.saveFailed, themeSaveFailed: appearance.saveFailed,
  };
}

export type Preferences = ReturnType<typeof createPreferences>;
