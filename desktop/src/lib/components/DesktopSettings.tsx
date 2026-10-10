import { frontendLogUnavailable, logError, type DiagnosticHealth } from "$lib/runtime-log";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { useI18n } from "$lib/i18n-react";
import type { DeviceSession } from "$lib/device-kernel";
import type { ThemeMode } from "$lib/types";
import { useAppUpdater } from "$lib/use-app-updater";
import { releaseNotesForDisplay, type DownloadProgress, type UpdateCheckResult } from "$lib/update-check";
import { formatBytes } from "$lib/log-storage";
import { useNativeMenu } from "$lib/use-native-menu";
import AppIcon from "./AppIcon";
import DesktopDialog from "./DesktopDialog";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { companyContact, helpContent, type HelpTopicId } from "$lib/help-content";
import { openHelpWindow, syncHelpWindow } from "$lib/help-window";
import { notificationDeviceTypes, type NotificationDeviceType, type NotificationLevel, type NotificationSettings } from "$lib/notification-settings";

type Props = {
  active: boolean;
  onOpen: () => void;
  sessions: DeviceSession[];
  themeMode: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  notificationSettings: NotificationSettings;
  notificationSaveFailed: boolean;
  onNotificationChange: (device: NotificationDeviceType, level: NotificationLevel, enabled: boolean) => void;
};

export function ReleaseNotesPanel({
  emptyText,
  notes,
  title,
  version,
}: {
  emptyText: string;
  notes: string | null;
  title: string;
  version: string;
}) {
  return (
    <section className="mt-4 overflow-hidden rounded-box border border-base-300 bg-base-200/45">
      <header className="flex items-center justify-between gap-3 border-b border-base-300 bg-base-100/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <AppIcon name="update" className="size-4" />
          </span>
          <h3 className="m-0 truncate text-sm font-extrabold">{title}</h3>
        </div>
        <span className="badge badge-sm badge-outline shrink-0 font-bold tabular-nums">
          v{version}
        </span>
      </header>
      <div className="max-h-56 overflow-y-auto px-4 py-3 text-sm leading-6 text-base-content/75">
        <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
          h1: ({ children }) => <h4 className="mb-1 mt-3 text-base font-extrabold text-base-content">{children}</h4>,
          h2: ({ children }) => <h4 className="mb-1 mt-3 font-extrabold text-base-content">{children}</h4>,
          h3: ({ children }) => <h5 className="mb-1 mt-3 font-bold">{children}</h5>,
          p: ({ children }) => <p className="my-2">{children}</p>,
          ul: ({ children }) => <ul className="my-2 list-disc pl-5">{children}</ul>,
          ol: ({ children, start }) => <ol start={start} className="my-2 list-decimal pl-5">{children}</ol>,
          a: ({ children, href }) => <a className="link link-primary break-all" href={href} target="_blank" rel="noreferrer">{children}</a>,
          pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded bg-base-200 p-2">{children}</pre>,
          code: ({ children, className }) => <code className={`rounded bg-base-200 px-1 font-mono ${className ?? ""}`}>{children}</code>,
          blockquote: ({ children }) => <blockquote className="my-2 border-l-2 border-primary pl-3">{children}</blockquote>,
          table: ({ children }) => <div className="overflow-x-auto"><table className="table table-sm">{children}</table></div>,
        }}>{notes || emptyText}</Markdown>
      </div>
    </section>
  );
}

export function UpdateDownloadProgress({ progress }: { progress: DownloadProgress }) {
  const { t } = useI18n();
  const label = t(progress.finished ? "update.installing" : "update.downloading");
  return <div className="settings-update-progress" role="status">
    <span>{label}{!progress.finished && progress.percent !== null ? ` ${progress.percent}%` : ""}</span>
    <progress aria-label={label} className="update-native-progress" max={100} value={progress.finished ? undefined : progress.percent ?? undefined} />
    <span>{formatBytes(progress.downloadedBytes)}{progress.totalBytes !== null ? ` / ${formatBytes(progress.totalBytes)}` : ""}</span>
  </div>;
}

export default function DesktopSettings({ active, onOpen, sessions, themeMode, onThemeChange, notificationSettings, notificationSaveFailed, onNotificationChange }: Props) {
  const { locale, setLocale, t } = useI18n();
  const [version, setVersion] = useState<string | null>(null);
  const nativeUpdateBusy = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const connected = sessions.filter((session) => session.connectionState === "connected").length;
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const updater = useAppUpdater(version, (result) => {
    if (!active) void checkNativeUpdate(result);
  });
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const [opening, setOpening] = useState(false);
  const [diagnosticHealth, setDiagnosticHealth] = useState<DiagnosticHealth | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<"readFailed" | "clearFailed" | "cleared" | "openFailed" | "debugFailed" | null>(null);
  const help = helpContent[locale];
  const openHelp = (topic: HelpTopicId) => {
    void openHelpWindow({ locale, theme: themeMode, topic }).catch(error => {
      void recordUiErrorDiagnosticEvent("general", error);
      void message(locale === "zh-CN" ? "无法打开帮助窗口，请重试。" : "Could not open Help. Please try again.", { title: help.title, kind: "error" });
    });
  };
  useNativeMenu({ locale, version, onSettings: onOpen, onCheckUpdates: () => void checkNativeUpdate(), onHelp: openHelp });
  useEffect(() => {
    void syncHelpWindow({ locale, theme: themeMode }).catch(error => recordUiErrorDiagnosticEvent("general", error));
  }, [locale, themeMode]);

  useEffect(() => { void getVersion().then(setVersion).catch(() => undefined); }, []);
  useEffect(() => {
    if (!active) return;
    headingRef.current?.closest("main")?.scrollTo({ top: 0 });
    headingRef.current?.focus({ preventScroll: true });
    let cancelled = false;
    setCacheBytes(null);
    setCacheNotice(null);
    void invoke<number>("diagnostic_cache_bytes").then((bytes) => {
      if (!cancelled) setCacheBytes(bytes);
    }).catch(() => { if (!cancelled) setCacheNotice("readFailed"); });
    return () => { cancelled = true; };
  }, [active]);

  async function checkNativeUpdate(automaticResult?: UpdateCheckResult) {
    if (nativeUpdateBusy.current || updater.downloading || updateDialogOpen) return;
    nativeUpdateBusy.current = true;
    const title = t("toolbar.checkUpdates");
    try {
      const result = automaticResult ?? await updater.checkNow(true);
      if (!result) {
        await message(t("update.failed"), { title, kind: "error" });
      } else if (!result.updateAvailable) {
        await message(`${t("update.latest")}\nv${result.latestVersion}`, { title, kind: "info" });
      } else {
        setUpdateDialogOpen(true);
      }
    } catch (error) {
      void recordUiErrorDiagnosticEvent("updateCheck", error);
    } finally { nativeUpdateBusy.current = false; }
  }

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const refresh = () => {
      void invoke<DiagnosticHealth>("diagnostic_health").then(value => { if (!disposed) setDiagnosticHealth(value); })
        .catch(() => { if (!disposed) setDiagnosticHealth(null); });
    };
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [active]);

  async function openLogFolder() {
    if (opening) return;
    setOpening(true);
    setCacheNotice(null);
    try { await invoke("open_diagnostic_folder"); }
    catch (error) { setCacheNotice("openFailed"); logError("logger.open_folder.failed", error); }
    finally { setOpening(false); }
  }

  async function toggleDebug() {
    if (debugBusy || !diagnosticHealth) return;
    setDebugBusy(true);
    try {
      await invoke("set_diagnostic_debug", { enabled: !diagnosticHealth.debugEnabled });
      setDiagnosticHealth(await invoke<DiagnosticHealth>("diagnostic_health"));
    } catch (error) { setCacheNotice("debugFailed"); logError("logger.debug.failed", error); }
    finally { setDebugBusy(false); }
  }

  async function clearCache() {
    if (clearing) return;
    setClearing(true);
    setCacheNotice(null);
    try {
      setCacheBytes(await invoke<number>("clear_diagnostic_cache"));
      setCacheNotice("cleared");
    } catch {
      setCacheNotice("clearFailed");
      // A partial filesystem failure must not leave the old size on screen.
      try { setCacheBytes(await invoke<number>("diagnostic_cache_bytes")); }
      catch { setCacheBytes(null); }
    } finally { setClearing(false); }
  }

  return <>
    {updateDialogOpen && updater.result && <DesktopDialog className="update-dialog" label={t("toolbar.checkUpdates")} onDismiss={() => setUpdateDialogOpen(false)} dismissDisabled={updater.downloading}>
      <div className="modal-box max-w-2xl">
        <h2 className="text-lg font-bold">{t(updater.result.updateAvailable ? "update.available" : "update.latest")} · v{updater.result.latestVersion}</h2>
        <p className="text-sm text-base-content/70">v{updater.result.currentVersion} → v{updater.result.latestVersion}</p>
        <ReleaseNotesPanel emptyText={t("update.noReleaseNotes")} notes={releaseNotesForDisplay(updater.result.notes, updater.result.currentVersion, locale)} title={t("update.releaseNotes")} version={updater.result.latestVersion} />
        {connected > 0 && <p className="mt-3" role="status">{t("update.disconnectFirst", { count: connected })}</p>}
        {updater.downloading && <UpdateDownloadProgress progress={updater.progress} />}
        {updater.installFailed && <p className="mt-3 text-error" role="alert">{t("update.installFailed")}</p>}
        <div className="modal-action">
          <button className="update-action" disabled={updater.downloading} onClick={() => setUpdateDialogOpen(false)}>{t("update.later")}</button>
          <button className="update-action" disabled={!updater.result?.updateAvailable || connected > 0 || updater.checking || updater.downloading} onClick={() => void updater.install(updater.result ?? undefined)}>{t(updater.downloading ? "update.updating" : "update.downloadAndInstall")}</button>
        </div>
      </div>
    </DesktopDialog>}
    {active ? (
      <section className="desktop-settings page-enter" aria-labelledby="settings-title">
        <header className="settings-heading">
          <h1 ref={headingRef} id="settings-title" tabIndex={-1}>{t("settings.title")}</h1>
        </header>
        <section className="settings-group" aria-label={t("settings.general")}>
          <label className="settings-row">
            <span>{t("toolbar.language")}</span>
            <select className="settings-select" value={locale} onChange={(event) => setLocale(event.target.value as "zh-CN" | "en")}>
              <option value="zh-CN">简体中文</option><option value="en">English</option>
            </select>
          </label>
          <label className="settings-row">
            <span>{t("toolbar.theme")}</span>
            <select className="settings-select" value={themeMode} onChange={(event) => onThemeChange(event.target.value as ThemeMode)}>
              <option value="system">{t("toolbar.themeSystem")}</option><option value="light">{t("toolbar.themeLight")}</option><option value="dark">{t("toolbar.themeDark")}</option>
            </select>
          </label>
        </section>
        <details className="settings-group settings-notifications" aria-labelledby="notification-settings-title">
          <summary className="settings-row settings-notification-summary">
            <h2 id="notification-settings-title">{t("settings.notifications")}</h2>
            <AppIcon name="chevron-left" className="settings-notification-chevron size-4" />
          </summary>
          {notificationDeviceTypes.map((device) => <fieldset key={device} className="settings-notification-device">
            <legend>{t(`settings.notifications.${device}`)}</legend>
            {(["warning", "fault"] as const).map((level) => <label key={level} className="settings-row settings-notification-level">
              <span>{t(level === "warning" ? "realtime.warning" : "realtime.faultLabel")}</span>
              <input type="checkbox" className="settings-switch" role="switch"
                aria-label={`${t(`settings.notifications.${device}`)} · ${t(level === "warning" ? "realtime.warning" : "realtime.faultLabel")}`}
                checked={notificationSettings[device][level]}
                onChange={(event) => onNotificationChange(device, level, event.target.checked)} />
            </label>)}
          </fieldset>)}
          {notificationSaveFailed && <p className="settings-notice text-error" role="status">{t("settings.notificationsSaveFailed")}</p>}
        </details>
        <section className="settings-group" aria-label={t("settings.cache")}>
          <div className="settings-row">
            <div className="settings-copy"><span>{t("settings.cache")}</span></div>
            <div className="settings-cache-actions">
              <span className="settings-cache-size tabular-nums" aria-live="polite">{cacheBytes === null ? "--" : formatBytes(cacheBytes)}</span>
              <button className="btn btn-sm" type="button" disabled={opening} aria-busy={opening} onClick={() => void openLogFolder()}>{t("settings.openLogFolder")}</button>
              <button className="btn btn-sm text-error" type="button" disabled={clearing || cacheBytes === null || cacheBytes === 0} aria-busy={clearing} onClick={() => void clearCache()}>
                {clearing ? t("settings.clearing") : t("settings.clearCache")}
              </button>
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-copy"><span>{t("settings.debugLogs")}</span><small>{t("settings.debugLogsHint")}</small></div>
            <input type="checkbox" className="settings-switch" role="switch" aria-label={t("settings.debugLogs")} checked={diagnosticHealth?.debugEnabled ?? false} disabled={debugBusy || !diagnosticHealth} onChange={() => void toggleDebug()} />
          </div>
          {(!diagnosticHealth || !diagnosticHealth.available || frontendLogUnavailable()) && <p className="settings-notice text-error" role="status">{t("settings.logUnavailable")}</p>}
          {diagnosticHealth && diagnosticHealth.droppedEvents > 0 && <p className="settings-notice text-error" role="status">{t("settings.logDropped", { count: diagnosticHealth.droppedEvents })}</p>}
          {cacheNotice && <p className={`settings-notice ${cacheNotice === "cleared" ? "" : "text-error"}`} role="status">{t(`settings.${cacheNotice}`)}</p>}
        </section>
        <section className="settings-group settings-update-card" aria-label={t("settings.updates")}>
          <div className="settings-row">
            <div className="settings-copy"><span>{t("settings.updates")}</span><small>v{version ?? "--"}</small></div>
            <button className="btn btn-sm" type="button" disabled={!version || updater.checking || updater.downloading} onClick={() => void updater.checkNow(true)}>
              {updater.checking ? t("update.checking") : t("toolbar.checkUpdates")}
            </button>
          </div>
          <div className="settings-card-body" aria-live="polite">
            {updater.failed && <p className="text-error">{t("update.failed")}</p>}
            {updater.result && <>
              <p>{t(updater.result.updateAvailable ? "update.available" : "update.latest")} · v{updater.result.latestVersion}</p>
              <ReleaseNotesPanel emptyText={t("update.noReleaseNotes")} notes={releaseNotesForDisplay(updater.result.notes, updater.result.currentVersion, locale)} title={t("update.releaseNotes")} version={updater.result.latestVersion} />
              {updater.result.updateAvailable && <>
                {connected > 0 && <p>{t("update.disconnectFirst", { count: connected })}</p>}
                <button className="btn btn-primary btn-sm mt-3" type="button" disabled={!updater.result?.updateAvailable || connected > 0 || updater.checking || updater.downloading} onClick={() => void updater.install(updater.result ?? undefined)}>
                  {updater.downloading ? t("update.updating") : t("update.downloadAndInstall")}
                </button>
              </>}
            </>}
            {updater.downloading && <UpdateDownloadProgress progress={updater.progress} />}
            {updater.installFailed && <p className="text-error">{t("update.installFailed")}</p>}
          </div>
        </section>
        <section className="settings-group" aria-label={help.title}>
          <div className="settings-row"><span>{help.title}</span></div>
          <div className="settings-help-actions">
            {(["start", "troubleshooting", "support"] as const).map(topic => <button key={topic} className="btn btn-sm"
              type="button" onClick={() => openHelp(topic)}>
              {topic === "start" ? help.title : help.topics[topic].title}
            </button>)}
          </div>
        </section>
        <section className="settings-group settings-about-card" aria-label={t("toolbar.about")}>
          <div className="settings-row"><div className="settings-copy"><span>{t("toolbar.about")}</span><small>{t("app.name")} · v{version ?? "--"}</small></div>
            <img className="h-9 w-20 object-contain" src="/logo.png" alt={t("app.logoAlt")} />
          </div>
          <dl className="settings-contact-list">
            <div><dt>{t("about.phone")}</dt><dd>{companyContact.phone}</dd></div>
            <div><dt>{t("about.website")}</dt><dd>{companyContact.website}</dd></div>
            <div><dt>{t("about.email")}</dt><dd>{companyContact.email}</dd></div>
          </dl>
        </section>
      </section>
  ) : null}
  </>;
}
