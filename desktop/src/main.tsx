import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import App from "./App";
import { I18nProvider } from "$lib/i18n-react";
import "./app.css";

// macOS and Windows configure a native material behind the WebView.
if (isTauri() && /^(Mac|Win)/.test(navigator.platform)) {
  document.documentElement.dataset.nativeWindowMaterial = navigator.platform.startsWith("Mac")
    ? "macos"
    : "windows";
}

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");
createRoot(root).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
