import { createRoot } from "react-dom/client";
import App from "./App";
import { I18nProvider } from "$lib/i18n-react";
import "./app.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");
createRoot(root).render(
  <I18nProvider>
    <App />
  </I18nProvider>,
);
