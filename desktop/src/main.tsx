import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import HelpCenter from "$lib/components/HelpCenter";
import { helpContent } from "$lib/help-content";
import { installAutoHideScrollbars } from "$lib/auto-hide-scrollbars";
import RuntimeErrorBoundary from "$lib/components/RuntimeErrorBoundary";
import { installRuntimeErrorHandlers } from "$lib/runtime-log";
import { I18nProvider } from "$lib/i18n-react";
import { desktopPlatform } from "$lib/desktop-platform";
import "./app.css";
import "./materials.css";
import "./native-controls.css";

// macOS and Windows configure a native material behind the WebView.
installRuntimeErrorHandlers();
const disposeScrollbars = installAutoHideScrollbars();
import.meta.hot?.dispose(disposeScrollbars);

const platform = desktopPlatform();
const isHelpWindow = new URLSearchParams(window.location.search).get("view") === "help";
document.documentElement.dataset.platform = platform;
if (isTauri() && platform !== "other" && !isHelpWindow) {
  document.documentElement.dataset.nativeWindowMaterial = platform;
}

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");
createRoot(root).render(
  <RuntimeErrorBoundary>
  <I18nProvider windowTitle={isHelpWindow ? locale => helpContent[locale].title : undefined}>
    {isHelpWindow ? <HelpCenter /> : <App />}
  </I18nProvider>
  </RuntimeErrorBoundary>,
);
