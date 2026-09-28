import { isTauri } from "@tauri-apps/api/core";
import { once } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { helpContent, type HelpTopicId } from "./help-content";
import type { Locale } from "./i18n";
import type { ThemeMode } from "./types";

export const HELP_WINDOW_EVENT = "smartlink:help-state";
export const HELP_WINDOW_READY = "smartlink:help-ready";
export type HelpWindowState = { locale: Locale; theme: ThemeMode; topic?: HelpTopicId };
type OpenHelpState = HelpWindowState & { topic: HelpTopicId };
type HelpWindow = Pick<WebviewWindow, "emitTo" | "unminimize" | "setFocus" | "show" | "destroy" | "once">;
export type HelpWindowDependencies = {
  available: () => boolean;
  find: () => Promise<HelpWindow | null>;
  create: (state: OpenHelpState) => HelpWindow;
  onReady: (listener: () => void) => Promise<() => void>;
  readyTimeoutMs: number;
};

const nativeDependencies: HelpWindowDependencies = {
  available: isTauri,
  find: () => WebviewWindow.getByLabel("help"),
  create: state => new WebviewWindow("help", {
    url: `index.html?${new URLSearchParams({ view: "help", ...state })}`,
    title: helpContent[state.locale].title,
    width: 900, height: 660, minWidth: 640, minHeight: 420,
    center: true, decorations: true, visible: false,
    theme: state.theme === "system" ? undefined : state.theme,
  }),
  onReady: listener => once(HELP_WINDOW_READY, listener),
  readyTimeoutMs: 15_000,
};

export function createHelpWindowController(dependencies: HelpWindowDependencies = nativeDependencies) {
  let queue = Promise.resolve();
  const enqueue = (action: () => Promise<void>) => {
    const task = queue.then(action);
    // A failed creation must not discard later opens or preference changes.
    queue = task.catch(() => undefined);
    return task;
  };

  const sync = (state: HelpWindowState) => enqueue(async () => {
    if (!dependencies.available()) return;
    const existing = await dependencies.find();
    if (existing) await existing.emitTo("help", HELP_WINDOW_EVENT, state);
  });

  const open = (state: OpenHelpState) => enqueue(async () => {
    if (!dependencies.available()) throw new Error("Help requires the desktop application");
    const existing = await dependencies.find();
    if (existing) {
      await existing.emitTo("help", HELP_WINDOW_EVENT, state);
      await existing.unminimize();
      await existing.setFocus();
      return;
    }
    let ready!: () => void;
    let failed!: (error: unknown) => void;
    const loaded = new Promise<void>((resolve, reject) => { ready = resolve; failed = reject; });
    const unlistenReady = await dependencies.onReady(ready);
    const timeout = setTimeout(() => failed(new Error("Help window did not become ready")), dependencies.readyTimeoutMs);
    let help: HelpWindow | undefined;
    let unlistenError: (() => void) | undefined;
    try {
      help = dependencies.create(state);
      unlistenError = await help.once("tauri://error", event => failed(event.payload));
      await loaded;
      await help.show();
      await help.setFocus();
    } catch (error) {
      await help?.destroy().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timeout);
      unlistenReady();
      unlistenError?.();
    }
  });
  return { open, sync };
}

const controller = createHelpWindowController();
export const openHelpWindow = controller.open;
export const syncHelpWindow = controller.sync;
