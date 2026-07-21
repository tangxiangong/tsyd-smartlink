import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useI18n } from "$lib/i18n-react";
import type { DeviceSession } from "$lib/device-kernel";
import type { PageKey, ThemeMode } from "$lib/types";
import { statusBadge } from "$lib/ui";
import { checkForUpdates, type UpdateCheckResult } from "$lib/update-check";
import AppIcon, { type AppIconName } from "./AppIcon";

type Props = {
  sessions: DeviceSession[];
  themeMode: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  onNavigate: (page: PageKey) => void;
};

const themeOptions: Array<{ value: ThemeMode; label: "toolbar.themeLight" | "toolbar.themeDark" | "toolbar.themeSystem"; icon: AppIconName }> = [
  { value: "light", label: "toolbar.themeLight", icon: "sun" },
  { value: "dark", label: "toolbar.themeDark", icon: "moon" },
  { value: "system", label: "toolbar.themeSystem", icon: "system" },
];

export default function StatusBar({ sessions, themeMode, onThemeChange, onNavigate }: Props) {
  const { locale, setLocale, t } = useI18n();
  const [version, setVersion] = useState("0.0.1");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateFailed, setUpdateFailed] = useState(false);
  const themeMenuRef = useRef<HTMLDetailsElement>(null);
  const languageMenuRef = useRef<HTMLDetailsElement>(null);
  const connected = sessions.filter((session) => session.connectionState === "connected").length;
  const alarms = sessions.reduce((count, session) => count + session.summary.alarmCount, 0);
  const themeIcon = themeOptions.find((option) => option.value === themeMode)?.icon ?? "system";

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => undefined);
  }, []);

  async function checkUpdate() {
    themeMenuRef.current?.removeAttribute("open");
    languageMenuRef.current?.removeAttribute("open");
    setUpdateOpen(true);
    setChecking(true);
    setUpdateFailed(false);
    setUpdateResult(null);
    try {
      setUpdateResult(await checkForUpdates(version));
    } catch {
      setUpdateFailed(true);
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <header className="navbar sticky top-0 z-30 min-h-16 gap-3 border-b border-base-300 bg-base-100/95 px-3 backdrop-blur sm:px-5">
        <button className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left" type="button" onClick={() => onNavigate("overview")}>
          <img className="h-7 w-[4.4rem] shrink-0 rounded-md bg-white/75 object-contain px-1 py-0.5" src="/brand-logo.png" alt={t("app.logoAlt")} />
          <p className="m-0 truncate text-sm font-extrabold leading-tight sm:text-base">SmartLink</p>
        </button>

        <div className="flex items-center gap-1.5">
          <span className={statusBadge(connected > 0 ? "ok" : "muted")}>{t("status.deviceOnline", { count: connected })}</span>
          {alarms > 0 && <span className={statusBadge("danger")}>{t("status.activeAlarms", { count: alarms })}</span>}

          <details ref={themeMenuRef} className="dropdown dropdown-end">
            <summary className="btn btn-ghost btn-sm btn-square" title={t("toolbar.theme")} aria-label={t("toolbar.theme")} onClick={() => languageMenuRef.current?.removeAttribute("open")}><AppIcon name={themeIcon} className="size-5" /></summary>
            <ul className="menu dropdown-content z-40 mt-2 w-36 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-lg">
              {themeOptions.map((option) => (
                <li key={option.value}><button className={themeMode === option.value ? "menu-active" : ""} type="button" onClick={() => { onThemeChange(option.value); themeMenuRef.current?.removeAttribute("open"); }}><AppIcon name={option.icon} className="size-4" />{t(option.label)}</button></li>
              ))}
            </ul>
          </details>

          <details ref={languageMenuRef} className="dropdown dropdown-end">
            <summary className="btn btn-ghost btn-sm min-w-9 px-2 text-xs font-black" title={t("toolbar.language")} aria-label={t("toolbar.language")} onClick={() => themeMenuRef.current?.removeAttribute("open")}>{locale === "zh-CN" ? "中" : "EN"}</summary>
            <ul className="menu dropdown-content z-40 mt-2 w-36 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-lg">
              <li><button className={locale === "zh-CN" ? "menu-active" : ""} type="button" onClick={() => { setLocale("zh-CN"); languageMenuRef.current?.removeAttribute("open"); }}>简体中文</button></li>
              <li><button className={locale === "en" ? "menu-active" : ""} type="button" onClick={() => { setLocale("en"); languageMenuRef.current?.removeAttribute("open"); }}>English</button></li>
            </ul>
          </details>

          <button className="btn btn-ghost btn-sm btn-square" type="button" title={t("toolbar.checkUpdates")} aria-label={t("toolbar.checkUpdates")} onClick={() => void checkUpdate()}><AppIcon name="refresh" className="size-5" /></button>
          <button className="btn btn-ghost btn-sm btn-square" type="button" title={t("toolbar.about")} aria-label={t("toolbar.about")} onClick={() => { themeMenuRef.current?.removeAttribute("open"); languageMenuRef.current?.removeAttribute("open"); setAboutOpen(true); }}><AppIcon name="info" className="size-5" /></button>
        </div>
      </header>

      {updateOpen && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-sm">
            <div className="flex items-center justify-between gap-3"><h2 className="m-0 text-lg font-extrabold">{t("toolbar.checkUpdates")}</h2><button className="btn btn-ghost btn-sm btn-square" type="button" aria-label={t("connection.close")} onClick={() => setUpdateOpen(false)}><AppIcon name="close" className="size-5" /></button></div>
            <div className="mt-5 text-center">
              {checking ? <span className="loading loading-spinner loading-md text-primary" /> : updateFailed ? <strong className="text-error">{t("update.failed")}</strong> : updateResult?.updateAvailable ? <><strong className="block text-lg">{t("update.available")}</strong><span className="mt-1 block text-sm tabular-nums text-base-content/50">v{updateResult.currentVersion} → v{updateResult.latestVersion}</span></> : <><strong className="block text-lg">{t("update.latest")}</strong><span className="mt-1 block text-sm tabular-nums text-base-content/50">v{version}</span></>}
            </div>
          </div>
          <button className="modal-backdrop cursor-default" type="button" aria-label={t("connection.close")} onClick={() => setUpdateOpen(false)} />
        </dialog>
      )}

      {aboutOpen && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-sm text-center">
            <button className="btn btn-ghost btn-sm btn-square absolute right-3 top-3" type="button" aria-label={t("connection.close")} onClick={() => setAboutOpen(false)}><AppIcon name="close" className="size-5" /></button>
            <img className="mx-auto h-12 w-28 object-contain" src="/brand-logo.png" alt={t("app.logoAlt")} />
            <h2 className="m-0 mt-4 text-xl font-extrabold">TSYD SmartLink</h2>
            <p className="m-0 mt-2 text-sm font-bold tabular-nums text-base-content/50">v{version}</p>
          </div>
          <button className="modal-backdrop cursor-default" type="button" aria-label={t("connection.close")} onClick={() => setAboutOpen(false)} />
        </dialog>
      )}
    </>
  );
}
