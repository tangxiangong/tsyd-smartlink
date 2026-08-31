import { describe, expect, test } from "bun:test";
import {
  listenSystemTheme,
  type SystemThemeDependencies,
} from "../src/lib/system-theme";

function controlledThemeDependencies(tauri: boolean) {
  let mediaDark = false;
  let mediaListener: (() => void) | null = null;
  let nativeListener: ((event: { payload: "light" | "dark" }) => void) | null = null;
  let nativeUnlistenCount = 0;

  const dependencies: SystemThemeDependencies = {
    matchMedia: () => ({
      get matches() {
        return mediaDark;
      },
      addEventListener: (_type, listener) => {
        mediaListener = listener;
      },
      removeEventListener: (_type, listener) => {
        if (mediaListener === listener) mediaListener = null;
      },
    }),
    isTauri: () => tauri,
    getCurrentWindow: () => ({
      theme: async () => "light",
      onThemeChanged: async (listener) => {
        nativeListener = listener;
        return () => {
          nativeUnlistenCount += 1;
        };
      },
    }),
  };

  return {
    dependencies,
    setMediaDark(value: boolean) {
      mediaDark = value;
      mediaListener?.();
    },
    setNativeTheme(value: "light" | "dark") {
      nativeListener?.({ payload: value });
    },
    nativeUnlistenCount: () => nativeUnlistenCount,
  };
}

describe("listenSystemTheme", () => {
  test("tracks browser colour-scheme changes outside Tauri", () => {
    const source = controlledThemeDependencies(false);
    const values: boolean[] = [];
    const unlisten = listenSystemTheme((value) => values.push(value), source.dependencies);

    source.setMediaDark(true);
    unlisten();
    source.setMediaDark(false);

    expect(values).toEqual([false, true]);
  });

  test("uses native Tauri theme events for live Windows changes", async () => {
    const source = controlledThemeDependencies(true);
    const values: boolean[] = [];
    const unlisten = listenSystemTheme((value) => values.push(value), source.dependencies);
    await Promise.resolve();

    source.setMediaDark(true);
    source.setNativeTheme("dark");
    source.setNativeTheme("light");
    unlisten();

    expect(values).toEqual([false, false, true, false]);
    expect(source.nativeUnlistenCount()).toBe(1);
  });
});
