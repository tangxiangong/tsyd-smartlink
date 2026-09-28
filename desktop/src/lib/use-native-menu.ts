import { defaultWindowIcon } from "@tauri-apps/api/app";
import { nativeAboutMetadata } from "./native-about";
import { nativeMenuIds } from "./native-menu-ids";
import { useEffect, useRef } from "react";
import { isTauri, type Resource } from "@tauri-apps/api/core";
import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import { desktopPlatform, SIDEBAR_TOGGLE_EVENT } from "./desktop-platform";
import { recordUiErrorDiagnosticEvent } from "./tauri-commands";
import type { Locale } from "./i18n";
import { helpContent, type HelpTopicId } from "./help-content";

type Options = { locale: Locale; version: string | null; onSettings: () => void; onCheckUpdates: () => void; onHelp: (topic: HelpTopicId) => void };

// Serialize rebuilds when the language changes during an IPC request.
let menuQueue = Promise.resolve();
let installedResources: Resource[] = [];
async function release(resources: Resource[]) {
  const results = await Promise.allSettled(resources.map((resource) => resource.close()));
  for (const result of results) {
    if (result.status === "rejected") recordUiErrorDiagnosticEvent("general", result.reason);
  }
}

export function useNativeMenu(options: Options) {
  const actions = useRef(options);
  actions.current = options;
  useEffect(() => {
    if (!isTauri() || desktopPlatform() !== "macos") return;
    let cancelled = false;
    menuQueue = menuQueue.then(async () => {
      if (cancelled) return;
      const id = nativeMenuIds();
      const zh = options.locale === "zh-CN";
      const resources: Resource[] = [];
      const keep = <T extends Resource>(resource: T): T => { resources.push(resource); return resource; };
      const menu = keep(await Menu.default());
      try {
        const submenus = (await menu.items()).map(keep);
        const app = submenus[0];
        if (!(app instanceof Submenu)) throw new Error("Application menu is missing");
        await app.setText("TSYD SmartLink");
        const about = await app.removeAt(0);
        await about?.close();
        const whenAvailable = (action: () => void) => () => {
          if (!document.querySelector("dialog[open]")) action();
        };
        const settingsItem = keep(await MenuItem.new({ id: id("settings"), text: zh ? "设置…" : "Settings…", accelerator: "Cmd+,",
          action: whenAvailable(() => actions.current.onSettings()) }));
        const appIcon = await defaultWindowIcon();
        if (appIcon) keep(appIcon);
        const aboutItem = keep(await PredefinedMenuItem.new({ text: zh ? "关于 TSYD SmartLink" : "About TSYD SmartLink",
          item: { About: nativeAboutMetadata(options.version, appIcon ?? undefined) } }));
        const updateItem = keep(await MenuItem.new({ id: id("update"), enabled: options.version !== null, text: zh ? "检查更新…" : "Check for Updates…",
          action: whenAvailable(() => actions.current.onCheckUpdates()) }));
        const settingsSeparator = keep(await PredefinedMenuItem.new({ item: "Separator" }));
        await app.insert([aboutItem, updateItem, settingsSeparator, settingsItem], 0);
        const titles: Record<string, string> = { Edit: "编辑", View: "显示", Window: "窗口", Help: "帮助" };
        const standardLabels: Record<string, string> = {
          Undo: "撤销", Redo: "重做", Cut: "剪切", Copy: "复制", Paste: "粘贴", "Select All": "全选",
          Minimize: "最小化", Zoom: "缩放", "Close Window": "关闭窗口", "Toggle Full Screen": "切换全屏",
          Services: "服务", "Hide Others": "隐藏其他", "Show All": "显示全部",
        };
        for (const submenu of submenus) {
          if (!(submenu instanceof Submenu)) continue;
          const title = await submenu.text();
          if (title === "File") {
            // The same native Close Window command remains in Window, including Cmd+W.
            await menu.remove(submenu);
            continue;
          }
          if (title === "View") {
            const sidebar = keep(await MenuItem.new({ id: id("sidebar"), text: zh ? "显示／隐藏侧栏" : "Toggle Sidebar", accelerator: "Cmd+B",
              action: whenAvailable(() => window.dispatchEvent(new Event(SIDEBAR_TOGGLE_EVENT))) }));
            await submenu.prepend(sidebar);
          }
          if (title === "Help") {
            const copy = helpContent[options.locale];
            for (const topic of ["start", "troubleshooting", "support"] as const) {
              await submenu.append(keep(await MenuItem.new({
                id: id(`help-${topic}`),
                text: topic === "start" ? copy.title : copy.topics[topic].title,
                action: () => actions.current.onHelp(topic),
              })));
            }
          }
          if (zh && titles[title]) await submenu.setText(titles[title]);
          if (zh) {
            // Keep predefined actions/accelerators; translate only the labels we own.
            // Services contents and Help search continue to be supplied by macOS.
            for (const item of (await submenu.items()).map(keep)) {
              const label = (await item.text()).replaceAll("&", "");
              const translated = standardLabels[label]
                ?? (label === "Hide" || label.startsWith("Hide ") ? "隐藏 TSYD SmartLink" : undefined)
                ?? (label === "Quit" || label.startsWith("Quit ") ? "退出 TSYD SmartLink" : undefined);
              if (translated) await item.setText(translated);
            }
          }
        }
        if (cancelled) { await release(resources); return; }
        const previous = await menu.setAsAppMenu();
        document.documentElement.dataset.nativeMenuReady = "true";
        const obsolete = installedResources;
        installedResources = resources;
        if (previous && !obsolete.some((resource) => resource.rid === previous.rid)) obsolete.push(previous);
        await release(obsolete);
      } catch (error) {
        await release(resources);
        throw error;
      }
    }).catch((error) => { recordUiErrorDiagnosticEvent("general", error); });
    return () => { cancelled = true; };
  }, [options.locale, options.version]);
}
