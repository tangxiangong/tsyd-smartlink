import { Image } from "@tarojs/components";
import { useAppDarkTheme } from "../app-chrome/theme-context";
import "./app-icon.css";

export type AppIconName =
  | "arrow"
  | "bluetooth"
  | "chevron-left"
  | "clipboard-list"
  | "close"
  | "cpr-device"
  | "device"
  | "devices"
  | "disconnect"
  | "file-down"
  | "info"
  | "infusion-pump"
  | "injection-pump"
  | "language"
  | "moon"
  | "plus"
  | "refresh"
  | "search"
  | "sun"
  | "system"
  | "trash"
  | "update"
  | "wifi";

export type AppIconTone = "content" | "error" | "muted" | "on-primary" | "primary";

export function AppIcon({
  name,
  tone = "primary",
  className = "",
}: {
  name: AppIconName;
  tone?: AppIconTone;
  className?: string;
}) {
  const dark = useAppDarkTheme();
  const resolvedTone = tone === "content" && dark ? "on-primary" : tone;
  return (
    <Image
      aria-hidden
      className={`app-icon ${className}`}
      src={`/assets/icons/variants/${resolvedTone}/${name}.svg`}
      mode="aspectFit"
    />
  );
}
