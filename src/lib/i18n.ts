import en from "../../locales/en.json";
import zhCN from "../../locales/zh-CN.json";

export const defaultLocale = "zh-CN" as const;

export const localeLabels = {
  "zh-CN": "简体中文",
  en: "English",
} as const;

export type Locale = keyof typeof localeLabels;

export type TranslationValues = Record<string, string | number>;
export type LocalizedText = string | { key: I18nKey; values?: TranslationValues };

export type I18nKey = keyof typeof zhCN;

export const dictionaries: Record<Locale, Record<I18nKey, string>> = {
  "zh-CN": zhCN,
  en,
};

export function normalizeLocale(value: string | null | undefined): Locale {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return defaultLocale;
  if (normalized.startsWith("zh")) return "zh-CN";
  if (normalized.startsWith("en")) return "en";
  return defaultLocale;
}

export function translate(locale: Locale, key: I18nKey, values: TranslationValues = {}): string {
  const template = dictionaries[locale]?.[key] ?? dictionaries[defaultLocale][key] ?? key;
  // 显式语言的业务消息和离线测试共用 NSH 词条。
  return template.replace(/%\{(\w+)\}/g, (match, name) => String(values[name] ?? match.slice(1)));
}

export function resolveLocalizedText(locale: Locale, text: LocalizedText): string {
  const resolved = typeof text === "string" ? text : translate(locale, text.key, text.values);
  return resolved.replaceAll("WiFi", "Wi-Fi");
}
