import type { AboutMetadata } from "@tauri-apps/api/menu";

export function nativeAboutMetadata(version: string | null, icon: AboutMetadata["icon"]): AboutMetadata {
  return {
    name: "TSYD SmartLink",
    version: version ?? "",
    // An omitted build string falls back to CFBundleVersion, repeating the version.
    shortVersion: "",
    icon,
    // The standard footer supplies native typography and centered alignment.
    copyright: "通盛易达\nhttps://tsydmed.com/\n4006-373-006 · tsydmed@126.com",
    // Clear the unstyled credits text, including when the system reuses its panel.
    credits: "",
  };
}
