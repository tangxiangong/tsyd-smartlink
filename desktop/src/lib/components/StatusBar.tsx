import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { save } from "@tauri-apps/plugin-dialog";
import { useI18n } from "$lib/i18n-react";
import { exportDiagnosticLogs } from "$lib/tauri-commands";
import type { DeviceSession } from "$lib/device-kernel";
import type { PageKey, ThemeMode } from "$lib/types";
import { statusBadge } from "$lib/ui";
import { useAppUpdater } from "$lib/use-app-updater";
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

const companyContact = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
} as const;

const toolbarButton = "btn btn-ghost btn-sm btn-square size-9 min-h-9";
const toolbarIcon = "size-5";

function ReleaseNotesPanel({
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
  const lines = (notes || emptyText).split("\n");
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
        {lines.map((line, index) => {
          if (line.startsWith("## ")) {
            return <h4 key={index} className="mb-1 mt-3 first:mt-0 text-sm font-extrabold text-base-content">{line.slice(3)}</h4>;
          }
          if (line.startsWith("- ")) {
            return (
              <p key={index} className="m-0 flex gap-2 py-0.5">
                <span aria-hidden="true" className="mt-[0.62rem] size-1.5 shrink-0 rounded-full bg-primary/70" />
                <span>{line.slice(2)}</span>
              </p>
            );
          }
          if (/^https?:\/\//.test(line)) {
            return <a key={index} className="link link-primary break-all font-semibold" href={line} target="_blank" rel="noreferrer">{line}</a>;
          }
          if (!line) return <div key={index} className="h-2" />;
          return <p key={index} className="m-0">{line}</p>;
        })}
      </div>
    </section>
  );
}

export default function StatusBar({ sessions, themeMode, onThemeChange, onNavigate }: Props) {
  const { locale, setLocale, t } = useI18n();
  const [version, setVersion] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [diagnosticExportState, setDiagnosticExportState] = useState<"idle" | "exporting" | "done" | "failed">("idle");
  const themeMenuRef = useRef<HTMLDetailsElement>(null);
  const languageMenuRef = useRef<HTMLDetailsElement>(null);
  const connected = sessions.filter((session) => session.connectionState === "connected").length;
  const alarms = sessions.reduce((count, session) => count + session.summary.alarmCount, 0);
  const themeIcon = themeOptions.find((option) => option.value === themeMode)?.icon ?? "system";
  const updater = useAppUpdater(version);

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => undefined);
  }, []);

  function checkUpdate() {
    themeMenuRef.current?.removeAttribute("open");
    languageMenuRef.current?.removeAttribute("open");
    void updater.checkNow(true);
  }

  async function exportDiagnostics() {
    setDiagnosticExportState("exporting");
    try {
      const selectedPath = await save({
        title: t("about.exportDiagnostics"),
        defaultPath: `SmartLink-diagnostics-${new Date().toISOString().slice(0, 10)}.log`,
        filters: [{ name: "SmartLink diagnostics", extensions: ["log"] }],
      });
      if (!selectedPath) {
        setDiagnosticExportState("idle");
        return;
      }
      await exportDiagnosticLogs(selectedPath);
      setDiagnosticExportState("done");
    } catch (error) {
      console.error("Unable to export SmartLink diagnostics", error);
      setDiagnosticExportState("failed");
    }
  }

  return (
    <>
      <header className="navbar sticky top-0 z-30 min-h-16 gap-3 border-b border-base-300 bg-base-100/95 px-3 backdrop-blur sm:px-5">
        <button className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left" type="button" onClick={() => onNavigate("overview")}>
          <img className="h-7 w-[4.4rem] shrink-0 rounded-md bg-white/75 object-contain px-1 py-0.5" src="/logo.png" alt={t("app.logoAlt")} />
          <p className="m-0 truncate text-sm font-extrabold leading-tight sm:text-base">{t("app.shortName")}</p>
        </button>

        <div className="flex items-center gap-1.5">
          <span className={statusBadge(connected > 0 ? "ok" : "muted")}>{t("status.deviceOnline", { count: connected })}</span>
          {alarms > 0 && <span className={statusBadge("danger")}>{t("status.activeAlarms", { count: alarms })}</span>}

          <details ref={themeMenuRef} className="dropdown dropdown-end">
            <summary className={toolbarButton} title={t("toolbar.theme")} aria-label={t("toolbar.theme")} onClick={() => languageMenuRef.current?.removeAttribute("open")}><AppIcon name={themeIcon} className={toolbarIcon} /></summary>
            <ul className="menu dropdown-content z-40 mt-2 w-36 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-lg">
              {themeOptions.map((option) => (
                <li key={option.value}><button className={themeMode === option.value ? "menu-active" : ""} type="button" onClick={() => { onThemeChange(option.value); themeMenuRef.current?.removeAttribute("open"); }}><AppIcon name={option.icon} className="size-4" />{t(option.label)}</button></li>
              ))}
            </ul>
          </details>

          <details ref={languageMenuRef} className="dropdown dropdown-end">
            <summary className={toolbarButton} title={t("toolbar.language")} aria-label={t("toolbar.language")} onClick={() => themeMenuRef.current?.removeAttribute("open")}><AppIcon name="language" className={toolbarIcon} /></summary>
            <ul className="menu dropdown-content z-40 mt-2 w-36 rounded-box border border-base-300 bg-base-100 p-1.5 shadow-lg">
              <li><button className={locale === "zh-CN" ? "menu-active" : ""} type="button" onClick={() => { setLocale("zh-CN"); languageMenuRef.current?.removeAttribute("open"); }}>简体中文</button></li>
              <li><button className={locale === "en" ? "menu-active" : ""} type="button" onClick={() => { setLocale("en"); languageMenuRef.current?.removeAttribute("open"); }}>English</button></li>
            </ul>
          </details>

          <button className={toolbarButton} type="button" title={t("toolbar.checkUpdates")} aria-label={t("toolbar.checkUpdates")} onClick={checkUpdate}><AppIcon name="update" className={toolbarIcon} /></button>
          <button className={toolbarButton} type="button" title={t("toolbar.about")} aria-label={t("toolbar.about")} onClick={() => { themeMenuRef.current?.removeAttribute("open"); languageMenuRef.current?.removeAttribute("open"); setAboutOpen(true); }}><AppIcon name="info" className={toolbarIcon} /></button>
        </div>
      </header>

      {updater.open && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-lg">
            <div className="flex items-center justify-between gap-3">
              <h2 className="m-0 text-lg font-extrabold">{t("toolbar.checkUpdates")}</h2>
              <button
                className="btn btn-ghost btn-sm btn-square"
                type="button"
                aria-label={t("connection.close")}
                disabled={updater.downloading}
                onClick={updater.close}
              >
                <AppIcon name="close" className="size-5" />
              </button>
            </div>

            {updater.checking ? (
              <div className="mt-8 flex flex-col items-center gap-3 text-center">
                <span className="loading loading-spinner loading-md text-primary" />
                <strong>{t("update.checking")}</strong>
              </div>
            ) : updater.failed ? (
              <div className="mt-8 text-center">
                <strong className="block text-error">{t("update.failed")}</strong>
                <button className="btn btn-primary btn-sm mt-5" type="button" onClick={() => void updater.checkNow(true)}>
                  {t("update.retry")}
                </button>
              </div>
            ) : updater.result?.updateAvailable ? (
              <div className="mt-5">
                <div className="rounded-box bg-primary/8 p-4 text-center">
                  <strong className="block text-lg">{t("update.available")}</strong>
                  <span className="mt-1 block text-sm tabular-nums text-base-content/60">
                    v{updater.result.currentVersion} → v{updater.result.latestVersion}
                  </span>
                </div>

                <ReleaseNotesPanel
                  emptyText={t("update.noReleaseNotes")}
                  notes={updater.result.notes}
                  title={t("update.releaseNotes")}
                  version={updater.result.latestVersion}
                />

                {updater.downloading && (
                  <div className="mt-5">
                    <div className="mb-2 flex items-center justify-between gap-3 text-sm font-bold">
                      <span>{updater.progress.finished ? t("update.installing") : t("update.downloading")}</span>
                      {updater.progress.percent !== null && <span className="tabular-nums">{updater.progress.percent}%</span>}
                    </div>
                    <progress
                      className="progress progress-primary w-full"
                      max={100}
                      value={updater.progress.percent ?? undefined}
                    />
                  </div>
                )}

                {updater.installFailed && (
                  <p className="mt-4 text-center text-sm font-bold text-error">{t("update.installFailed")}</p>
                )}

                {connected > 0 && !updater.downloading && (
                  <div role="alert" className="alert alert-warning mt-4 py-3 text-sm">
                    <AppIcon name="info" className="size-5 shrink-0" />
                    <span>{t("update.disconnectFirst", { count: connected })}</span>
                  </div>
                )}

                <div className="modal-action">
                  <button className="btn btn-ghost" type="button" disabled={updater.downloading} onClick={updater.close}>
                    {t("update.later")}
                  </button>
                  <button
                    className="btn btn-primary"
                    type="button"
                    disabled={updater.downloading || connected > 0}
                    onClick={() => void updater.install()}
                  >
                    {updater.downloading ? t("update.updating") : t("update.downloadAndInstall")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-5">
                <div className="rounded-box bg-success/8 p-4 text-center">
                  <strong className="block text-lg">{t("update.latest")}</strong>
                  <span className="mt-1 block text-sm tabular-nums text-base-content/50">
                    v{updater.result?.latestVersion ?? version ?? "—"}
                  </span>
                </div>
                {updater.result && (
                  <ReleaseNotesPanel
                    emptyText={t("update.noReleaseNotes")}
                    notes={updater.result.notes}
                    title={t("update.releaseNotes")}
                    version={updater.result.latestVersion}
                  />
                )}
              </div>
            )}
          </div>
          <button className="modal-backdrop cursor-default" type="button" aria-label={t("connection.close")} disabled={updater.downloading} onClick={updater.close} />
        </dialog>
      )}

      {aboutOpen && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-md text-center">
            <button className="btn btn-ghost btn-sm btn-square absolute right-3 top-3" type="button" aria-label={t("connection.close")} onClick={() => setAboutOpen(false)}><AppIcon name="close" className="size-5" /></button>
            <img className="mx-auto h-12 w-28 object-contain" src="/logo.png" alt={t("app.logoAlt")} />
            <h2 className="m-0 mt-4 text-xl font-extrabold">{t("app.name")}</h2>
            <p className="m-0 mt-2 text-sm font-bold tabular-nums text-base-content/50">v{version ?? "—"}</p>
            <dl className="mt-5 divide-y divide-base-300 rounded-box border border-base-300 bg-base-200/55 px-4 text-left text-sm">
              <div className="grid grid-cols-[4.5rem_1fr] gap-3 py-3">
                <dt className="font-bold text-base-content/55">{t("about.phone")}</dt>
                <dd className="m-0 select-text font-semibold tabular-nums">{companyContact.phone}</dd>
              </div>
              <div className="grid grid-cols-[4.5rem_1fr] gap-3 py-3">
                <dt className="font-bold text-base-content/55">{t("about.website")}</dt>
                <dd className="m-0 select-text break-all font-semibold">{companyContact.website}</dd>
              </div>
              <div className="grid grid-cols-[4.5rem_1fr] gap-3 py-3">
                <dt className="font-bold text-base-content/55">{t("about.email")}</dt>
                <dd className="m-0 select-text break-all font-semibold">{companyContact.email}</dd>
              </div>
            </dl>
            <div className="mt-5 rounded-box border border-base-300 bg-base-200/55 p-4 text-left">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <strong className="block text-sm">{t("about.diagnostics")}</strong>
                  <span className="mt-1 block text-xs leading-5 text-base-content/60">{t("about.diagnosticsDescription")}</span>
                </div>
                <button
                  className="btn btn-primary btn-sm shrink-0"
                  type="button"
                  disabled={diagnosticExportState === "exporting"}
                  onClick={() => void exportDiagnostics()}
                >
                  <AppIcon name="arrow" className="size-4 rotate-90" />
                  {diagnosticExportState === "exporting" ? t("about.exportingDiagnostics") : t("about.exportDiagnostics")}
                </button>
              </div>
              {diagnosticExportState === "done" && <p className="m-0 mt-2 text-xs font-bold text-success">{t("about.exportDiagnosticsDone")}</p>}
              {diagnosticExportState === "failed" && <p className="m-0 mt-2 text-xs font-bold text-error">{t("about.exportDiagnosticsFailed")}</p>}
            </div>
          </div>
          <button className="modal-backdrop cursor-default" type="button" aria-label={t("connection.close")} onClick={() => setAboutOpen(false)} />
        </dialog>
      )}
    </>
  );
}
