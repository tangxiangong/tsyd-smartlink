export type DesktopPlatform = "macos" | "windows" | "other";

export function desktopPlatform(platform = typeof navigator === "undefined" ? "" : navigator.platform): DesktopPlatform {
  if (platform.startsWith("Mac")) return "macos";
  if (platform.startsWith("Win")) return "windows";
  return "other";
}

export function sidebarShortcut(platform: DesktopPlatform) {
  return platform === "macos"
    ? { label: "⌘B", aria: "Meta+B" }
    : { label: "Ctrl+B", aria: "Control+B" };
}

type ShortcutEvent = Pick<KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" |
  "defaultPrevented" | "isComposing" | "repeat">;

export function isSidebarShortcut(event: ShortcutEvent, platform: DesktopPlatform): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat ||
      event.altKey || event.shiftKey || event.key.toLowerCase() !== "b") return false;
  return platform === "macos"
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export const SIDEBAR_TOGGLE_EVENT = "smartlink:toggle-sidebar";
