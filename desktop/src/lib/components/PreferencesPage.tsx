import { useState } from "react";
import { localeLabels, type I18nKey, type Locale } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import { buttonBase, eyebrow, pageShell, surface } from "$lib/ui";
import type { DeviceState, ThemeMode } from "$lib/types";
import IconLabel from "./IconLabel";

type Props = {
  device: DeviceState;
  themeMode: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
};

const themeOptions: { value: ThemeMode; labelKey: I18nKey; icon: string }[] = [
  { value: "light", labelKey: "preferences.light", icon: "sun" },
  { value: "dark", labelKey: "preferences.dark", icon: "moon" },
  { value: "system", labelKey: "preferences.system", icon: "check-circle" },
];

const languageOptions = Object.keys(localeLabels) as Locale[];

export default function PreferencesPage({ device, themeMode, onThemeChange }: Props) {
  const { locale, setLocale, t } = useI18n();
  const [cacheCleared, setCacheCleared] = useState(false);

  const connected = device.connectionState === "connected";
  const connectionKindLabel =
    device.connectionKind === "wifi" ? "WiFi" : device.connectionKind === "bluetooth" ? t("status.bluetooth") : t("status.notSelected");
  const serialLabel = connected ? device.serial : t("preferences.waitingSelection");

  const deviceItems: [string, string][] = [
    [t("preferences.connectionKind"), connectionKindLabel],
    [t("preferences.serial"), serialLabel],
    [t("preferences.model"), device.model],
    [t("preferences.firmware"), device.firmware],
  ];

  return (
    <section className={pageShell} aria-labelledby="preferences-title">
      <div>
        <p className={eyebrow}>{t("preferences.title")}</p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`grid content-start gap-3 p-4 ${surface}`} aria-label={t("preferences.deviceParams")}>
          <h2 className="m-0 text-sm font-bold text-base-content">{t("preferences.deviceInfo")}</h2>
          <dl className="m-0 grid gap-x-4 gap-y-2 sm:grid-cols-2">
            {deviceItems.map((item) => (
              <div
                key={item[0]}
                className="flex min-w-0 items-baseline justify-between gap-2 border-b border-base-200 pb-1.5"
              >
                <dt className="shrink-0 text-xs font-semibold text-base-content/55">{item[0]}</dt>
                <dd className="m-0 truncate text-sm font-bold tabular-nums">{item[1]}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className={`grid content-start gap-3 p-4 ${surface}`} aria-label={t("preferences.softwareParams")}>
          <h2 className="m-0 text-sm font-bold text-base-content">{t("preferences.appearance")}</h2>

          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-base-content/55">{t("preferences.theme")}</span>
            <div className="join w-full" role="group" aria-label={t("preferences.themeAria")}>
              {themeOptions.map((option) => (
                <button
                  key={option.value}
                  className={`btn join-item flex-1 ${themeMode === option.value ? "btn-primary" : "btn-outline"}`}
                  type="button"
                  aria-pressed={themeMode === option.value}
                  onClick={() => onThemeChange(option.value)}
                >
                  <IconLabel icon={option.icon} label={t(option.labelKey)} size={15} />
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-base-content/55">{t("preferences.language")}</span>
            <div className="join w-full" role="group" aria-label={t("preferences.languageAria")}>
              {languageOptions.map((option) => (
                <button
                  key={option}
                  className={`btn join-item flex-1 ${locale === option ? "btn-primary" : "btn-outline"}`}
                  type="button"
                  aria-pressed={locale === option}
                  onClick={() => setLocale(option)}
                >
                  {localeLabels[option]}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <span className="text-xs font-semibold text-base-content/55">{t("preferences.cache")}</span>
            <button
              className={`${buttonBase} justify-self-start`}
              type="button"
              disabled={cacheCleared}
              onClick={() => setCacheCleared(true)}
            >
              <IconLabel
                icon={cacheCleared ? "check-circle" : "refresh"}
                label={cacheCleared ? t("preferences.cacheCleared") : t("preferences.clearCache")}
                size={15}
              />
            </button>
          </div>
        </section>
      </div>
    </section>
  );
}
