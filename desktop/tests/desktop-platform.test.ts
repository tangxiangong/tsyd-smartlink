import { describe, expect, test } from "bun:test";
import { desktopPlatform, isSidebarShortcut, sidebarShortcut } from "../src/lib/desktop-platform";

const key = {
  key: "b", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false,
  defaultPrevented: false, isComposing: false, repeat: false,
};

describe("desktop sidebar shortcuts", () => {
  test("detects Windows WebView and macOS platforms", () => {
    expect(desktopPlatform("Win32")).toBe("windows");
    expect(desktopPlatform("MacIntel")).toBe("macos");
    expect(desktopPlatform("Linux x86_64")).toBe("other");
  });

  test("Windows uses Control, not the Windows key", () => {
    expect(sidebarShortcut("windows")).toEqual({ label: "Ctrl+B", aria: "Control+B" });
    expect(isSidebarShortcut({ ...key, ctrlKey: true }, "windows")).toBe(true);
    expect(isSidebarShortcut({ ...key, metaKey: true }, "windows")).toBe(false);
  });

  test("macOS retains Command B", () => {
    expect(sidebarShortcut("macos")).toEqual({ label: "⌘B", aria: "Meta+B" });
    expect(isSidebarShortcut({ ...key, metaKey: true, key: "B" }, "macos")).toBe(true);
    expect(isSidebarShortcut({ ...key, ctrlKey: true }, "macos")).toBe(false);
  });

  test("ignores typing, extra modifiers, repeats and consumed events", () => {
    expect(isSidebarShortcut(key, "windows")).toBe(false);
    for (const flag of ["metaKey", "altKey", "shiftKey", "repeat", "isComposing", "defaultPrevented"] as const) {
      expect(isSidebarShortcut({ ...key, ctrlKey: true, [flag]: true }, "windows")).toBe(false);
    }
    expect(isSidebarShortcut({ ...key, ctrlKey: true, key: "n" }, "windows")).toBe(false);
  });
});
