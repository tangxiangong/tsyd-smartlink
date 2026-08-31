import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

type SystemTheme = "light" | "dark";

type MediaQuerySource = {
  matches: boolean;
  addEventListener: (type: "change", listener: () => void) => void;
  removeEventListener: (type: "change", listener: () => void) => void;
};

type NativeThemeSource = {
  theme: () => Promise<SystemTheme | null>;
  onThemeChanged: (
    listener: (event: { payload: SystemTheme }) => void,
  ) => Promise<() => void>;
};

export type SystemThemeDependencies = {
  matchMedia: (query: string) => MediaQuerySource;
  isTauri: () => boolean;
  getCurrentWindow: () => NativeThemeSource;
};

const defaultDependencies: SystemThemeDependencies = {
  matchMedia: (query) => window.matchMedia(query),
  isTauri,
  getCurrentWindow,
};

export function listenSystemTheme(
  listener: (prefersDark: boolean) => void,
  dependencies: SystemThemeDependencies = defaultDependencies,
) {
  const mediaQuery = dependencies.matchMedia("(prefers-color-scheme: dark)");
  let disposed = false;
  let preferNativeTheme = dependencies.isTauri();
  let unlistenNativeTheme: (() => void) | null = null;

  const emit = (prefersDark: boolean) => {
    if (!disposed) listener(prefersDark);
  };
  const updateFromMediaQuery = () => {
    if (!preferNativeTheme) emit(mediaQuery.matches);
  };

  // Apply a synchronous initial value while the native Tauri query resolves.
  emit(mediaQuery.matches);
  mediaQuery.addEventListener("change", updateFromMediaQuery);

  if (preferNativeTheme) {
    try {
      const appWindow = dependencies.getCurrentWindow();
      void appWindow.theme()
        .then((theme) => {
          if (theme) emit(theme === "dark");
        })
        .catch(() => undefined);
      void appWindow.onThemeChanged(({ payload }) => {
        emit(payload === "dark");
      }).then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        unlistenNativeTheme = unlisten;
      }).catch(() => {
        preferNativeTheme = false;
        updateFromMediaQuery();
      });
    } catch {
      preferNativeTheme = false;
      updateFromMediaQuery();
    }
  }

  return () => {
    disposed = true;
    mediaQuery.removeEventListener("change", updateFromMediaQuery);
    unlistenNativeTheme?.();
  };
}
