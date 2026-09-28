import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { defaultLocale, normalizeLocale, translate, type I18nKey, type Locale } from "$lib/i18n";

type I18nContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: I18nKey, values?: Record<string, string | number>) => string;
};

const storageKey = "tsyd-smartlink-locale";
const I18nContext = createContext<I18nContextValue | null>(null);

function initialLocale(): Locale {
  if (typeof window === "undefined") return defaultLocale;
  return normalizeLocale(window.localStorage.getItem(storageKey) ?? window.navigator.language);
}

export function I18nProvider({ children, windowTitle }: { children: ReactNode; windowTitle?: (locale: Locale) => string }) {
  const [locale, setLocale] = useState<Locale>(initialLocale);

  useEffect(() => {
    const title = windowTitle?.(locale) ?? translate(locale, "app.title");
    window.localStorage.setItem(storageKey, locale);
    document.documentElement.lang = locale === "zh-CN" ? "zh-Hans-CN" : "en";
    document.title = title;
    if (isTauri()) {
      void getCurrentWindow().setTitle(title).catch(() => undefined);
    }
  }, [locale, windowTitle]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: (key, values) => translate(locale, key, values),
    }),
    [locale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return context;
}
