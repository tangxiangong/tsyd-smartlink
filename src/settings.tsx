import { Clipboard, Image, Scroll, Storage, Text, View, appInfo, cleanup, computed, effect, openUrl, platform, resource, signal, type Accessor, type JSX, type ScrollRef } from "nsh";
import { Window } from "nsh/desktop";
import { AlertDialog, TextView } from "nsh/base";
import { checkForPackage, downloadPackage, checkForUpdate, downloadUpdate, installAndRestart, shellInfo, type AppUpdate, type UpdateProgress } from "nsh/updater";
import { Release, SmartLink } from "tsyd-smartlink/native";
import aboutIcon from "../shared/assets/icon.png";
import { companyContact, helpContent, helpTopicIds, type HelpTopicId } from "./lib/help-content";
import { localeLabels, type Locale } from "./lib/i18n";
import { formatBytes } from "./lib/log-storage";
import { notificationDeviceTypes } from "./lib/notification-settings";
import { releaseNotesForDisplay } from "./lib/release-notes";
import { flushRuntimeLogs, frontendLogUnavailable, logError, logRuntime, type DiagnosticHealth } from "./lib/runtime-log";
import { invoke } from "./lib/runtime-host";
import type { ThemeMode } from "./lib/types";
import type { Preferences, Translate } from "./preferences";
import { continuousCornerStyle, isIos, isLinux, isMacos, isWindows, macosLiquidGlass, macosSidebarBackdrop, windowsChromeFillClass, windowsMicaBackdrop } from "./ui/appearance";
import { Action, Choice, CollapsibleSection, Copy, Modal, NavigationRow, ProgressBar, RadioChoices, Section, SidebarTabs, Toggle, mobile } from "./ui/controls";
import { AppIcon } from "./ui/AppIcon";
import { transitionColorsFast, transitionTransformBase } from "./ui/motion";

const startupCheckDelay = 8000;
const checkInterval = 6 * 60 * 60_000;
type UpdateStatus = "available" | "latest" | "failed" | "unconfigured";

async function checkSignedUpdate<T>(check: () => Promise<T>) {
  // 发布脚本为独立签名最多退避 30 秒，再留 10 秒重读整对文件。
  for (const delay of [500, 1_500, 3_000, 5_000, 10_000, 10_000, 10_000]) {
    try {
      return await check();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== "update manifest: the signature does not match the app's publicKey" &&
        !/\/latest\.json\.sig: HTTP (403|404)$/.test(message)) throw error;
      await new Promise<void>(resolve => setTimeout(resolve, delay));
    }
  }
  return check();
}

/** 更新使用 NSH 的整包校验和安装流程。安装前等待设备断开并将诊断日志落盘。 */
export function createUpdates(
  preferences: Preferences,
  online: Accessor<number>,
  settingsActive: Accessor<boolean>,
  connectionBusy: Accessor<boolean>,
) {
  const selectedUpdate = signal<{ update: AppUpdate; locale: Locale } | null>(null);
  const result = () => selectedUpdate()?.update ?? null;
  const localizedNotes = () => {
    const selected = selectedUpdate();
    return selected?.locale === preferences.locale() ? selected.update.notes : null;
  };
  const localizedNotesReady = () => selectedUpdate()?.locale === preferences.locale();
  const checking = signal(false);
  const downloading = signal(false);
  const installing = signal(false);
  const status = signal<"idle" | UpdateStatus>("idle");
  const dialogMode = signal<"check" | "notes" | null>(null);
  const menuAlertOpen = signal(false);
  const installFailed = signal(false);
  const progress = signal<UpdateProgress | null>(null);
  const installBlocked = () => online() > 0 || connectionBusy();
  const shell = shellInfo();
  const installedVersion = shell.version;
  const version = installedVersion ?? appInfo().version ?? "--";
  let pendingCheck: Promise<{ status: UpdateStatus; manual: boolean }> | null = null;
  let manualCheck = false;
  let menuChecking = false;
  const bundledNotes = resource(async ({ signal }) => {
    const entries = await Promise.all(Object.keys(localeLabels).map(async language => {
      try {
        const response = await fetch(`asset:/@smartlink-native/release-notes/${language}.md`, { signal });
        if (!response.ok) throw new Error(`release notes asset status ${response.status}`);
        return [language, await response.text()] as const;
      } catch (error) {
        if (!signal.aborted) logError("update.notes.failed", error);
        return [language, null] as const;
      }
    }));
    return Object.fromEntries(entries);
  });
  const currentNotes = resource(
    () => installedVersion && (status() === "latest" || dialogMode() === "notes")
      ? preferences.locale()
      : null,
    async (locale, { signal }) => {
      try {
        const notes = await Release.currentNotes(locale);
        return { locale, notes: releaseNotesForDisplay(notes, installedVersion ?? undefined) };
      } catch (error) {
        if (!signal.aborted) logError("update.notes.failed", error);
        return { locale, notes: null };
      }
    },
  );
  const installedNotes = (locale: Locale) => {
    const remote = currentNotes();
    return (remote?.locale === locale ? remote.notes : null)
      ?? releaseNotesForDisplay(bundledNotes()?.[locale]);
  };
  const installedNotesLoading = () => currentNotes.loading() || bundledNotes.loading();

  const stagedBuildKey = "tsyd-smartlink.ota.staged-build";
  async function stagePackage() {
    if (!shell.packages) return;
    try {
      const update = await checkSignedUpdate(() => checkForPackage({ locale: preferences.locale() }));
      if (!update || update.version !== installedVersion) return;
      // 回退后等待更高修订号，避免每次启动都重新下载同一个失败的包。
      if (Number(await Storage.getItem(stagedBuildKey)) >= update.build) return;
      await downloadPackage();
      await Storage.setItem(stagedBuildKey, String(update.build));
      logRuntime("update.package.staged", { build: update.build });
    } catch (error) {
      logError("update.package.failed", error);
    }
  }

  async function fetchUpdate() {
    try {
      if (!installedVersion) {
        if (manualCheck) status.set("unconfigured");
        return { status: "unconfigured", manual: manualCheck } as const;
      }
      const locale = preferences.locale();
      const update = await checkSignedUpdate(() => checkForUpdate({ locale, channel: "stable" }));
      selectedUpdate.set(update ? { update, locale } : null);
      const next = update ? "available" : "latest";
      if (next === "latest" && status() === "latest" && !currentNotes.loading()) currentNotes.refetch();
      status.set(next);
      return { status: next, manual: manualCheck } as const;
    } catch (error) {
      logError("update.check.failed", error);
      // 定时检测失败时保留上次结果，用户主动检测失败才更新提示。
      if (manualCheck) {
        selectedUpdate.set(null);
        status.set("failed");
      }
      return { status: "failed", manual: manualCheck } as const;
    }
  }

  function requestCheck(manual: boolean) {
    manualCheck ||= manual;
    if (manual) {
      installFailed.set(false);
      progress.set(null);
      if (status() === "failed") status.set("idle");
    }
    checking.set(true);
    pendingCheck ??= (async () => {
      const outcome = await fetchUpdate();
      if (!manualCheck) await stagePackage();
      return { ...outcome, manual: manualCheck };
    })().finally(() => {
      pendingCheck = null;
      manualCheck = false;
      checking.set(false);
    });
    return pendingCheck;
  }

  function checkInline() {
    if (!downloading() && version !== "--") void requestCheck(true);
  }

  async function check(manual: boolean) {
    if (downloading() || version === "--" || (manual && menuChecking)) return;
    if (!manual) {
      const outcome = await requestCheck(false);
      if (!outcome.manual && outcome.status === "available" && !settingsActive()
        && !connectionBusy() && !menuAlertOpen() && dialogMode() === null) {
        dialogMode.set("check");
      }
      return;
    }
    menuChecking = true;
    try {
      const outcome = await requestCheck(true);
      if (outcome.status === "available") {
        dialogMode.set("check");
        return;
      }
      const { t } = preferences;
      const description = outcome.status === "latest" ? `${t("update.latest")}\nv${version}`
        : t(outcome.status === "unconfigured" ? "update.sourceUnavailable" : "update.failed");
      menuAlertOpen.set(true);
      await AlertDialog.show({
        title: t("toolbar.checkUpdates"), description,
        actions: [{ id: "close", label: t("connection.close"), role: "cancel" }],
        closeOnEscape: true,
      });
    } catch (error) {
      logError("update.dialog.failed", error);
    } finally {
      menuAlertOpen.set(false);
      menuChecking = false;
    }
  }

  async function install() {
    const update = result();
    if (!update || checking() || downloading() || installBlocked()) return;
    downloading.set(true);
    installFailed.set(false);
    progress.set(null);
    try {
      if (!update.canInstall) {
        if (!(await openUrl(update.url)).opened) throw new Error("无法打开更新地址");
        return;
      }
      await downloadUpdate(progress.set);
      if (installBlocked()) return;
      installing.set(true);
      // 诊断不可用时仍允许更新，重启前再确认没有新的设备操作。
      await flushRuntimeLogs().catch(error => logError("diagnostics.flush.failed", error));
      if (installBlocked()) return;
      await installAndRestart();
    } catch (error) {
      logError("update.install.failed", error);
      installFailed.set(true);
    } finally {
      installing.set(false);
      downloading.set(false);
    }
  }
  const backgroundCheck = () => {
    if (isIos) void stagePackage();
    else void check(false);
  };
  const initial = setTimeout(backgroundCheck, startupCheckDelay);
  const periodic = setInterval(backgroundCheck, checkInterval);
  cleanup(() => { clearTimeout(initial); clearInterval(periodic); });
  effect(() => {
    const selected = selectedUpdate();
    if ((dialogMode() === "check" || settingsActive()) && selected && selected.locale !== preferences.locale()
      && !checking() && !downloading()) void requestCheck(true);
  });
  return {
    result, localizedNotes, localizedNotesReady, checking, downloading, installing, status, dialogMode, installFailed, progress, version,
    online, installBlocked, check, checkInline, install,
    installedNotes, installedNotesLoading, dialog: () => dialogMode() !== null || menuAlertOpen(),
    showReleaseNotes: () => { if (!downloading()) dialogMode.set("notes"); },
    closeDialog: () => dialogMode.set(null),
  };
}

export type Updates = ReturnType<typeof createUpdates>;

function ReleaseNotes(props: { title?: string; notes: string | null; ready: boolean; t: Translate }) {
  return <Section plain class="min-h-0 shrink-1" title={props.title}>
    <If when={props.ready}>
      <Scroll class="max-h-56 shrink">
        <TextView selectable markdown={props.notes || props.t("update.noReleaseNotes")} options={{ html: false, math: false }}
          classes={{
            root: "text-sm leading-6 text-foreground/80", heading: "mt-3 mb-1 font-semibold text-foreground",
            heading1: "text-base", heading2: "text-sm", heading3: "text-sm", paragraph: "my-2",
            link: "text-primary", code: "rounded-sm bg-muted px-1 font-mono"
          }}
          onLinkPress={event => { if (/^https?:\/\//i.test(event.url)) void openUrl(event.url); }} />
      </Scroll>
    </If>
  </Section>;
}

function UpdateDownloadProgress(props: { updates: Updates; t: Translate }) {
  const received = () => props.updates.progress()?.received ?? null;
  const total = () => props.updates.progress()?.total ?? null;
  const percent = () => {
    const length = total();
    return !props.updates.installing() && length !== null && length > 0 ? Math.min(100, Math.round(100 * (received() ?? 0) / length)) : null;
  };
  const label = () => {
    const base = props.t(props.updates.installing() ? "update.installing" : "update.downloading");
    return percent() !== null ? `${base} ${percent()}%` : base;
  };
  const bytes = () => {
    const length = total();
    const size = (props.updates.installing() ? length : null) ?? received();
    return size === null ? undefined : `${formatBytes(size)}${length !== null ? ` / ${formatBytes(length)}` : ""}`;
  };
  return <ProgressBar compact label={label()} secondaryLabel={bytes()} percent={percent()} />;
}

function UpdateConnectionNotice(props: { updates: Updates; t: Translate }) {
  return <If when={props.updates.installBlocked()}>
    <Copy text={props.updates.online() > 0
      ? props.t("update.disconnectFirst", { count: props.updates.online() })
      : props.t("update.connectionBusy")} />
  </If>;
}

function displayedUpdateNotes(updates: Updates, locale: Locale, currentOnly = false) {
  return !currentOnly && updates.result() ? releaseNotesForDisplay(updates.localizedNotes(), updates.version)
    : updates.installedNotes(locale);
}

export function UpdateDialog(props: { preferences: Preferences; updates: Updates }) {
  const { t, locale } = props.preferences;
  const update = props.updates;
  const currentOnly = () => update.dialogMode() === "notes";
  const available = () => currentOnly() ? null : update.result();
  const latestVersion = () => available()?.version ?? update.version;
  const notes = computed(() => displayedUpdateNotes(update, locale(), currentOnly()));
  const summary = () => {
    if (update.checking()) return t("update.checking");
    switch (update.status()) {
      case "available": return t("update.available");
      case "latest": return t("update.latest");
      case "failed": return t("update.failed");
      case "unconfigured": return t("update.sourceUnavailable");
      default: return t("toolbar.checkUpdates");
    }
  };
  const installActionLabel = () => {
    if (update.downloading()) return t("update.updating");
    return t(available()?.canInstall === false ? "update.openDownloadPage" : "update.downloadAndInstall");
  };
  const dialogActionClass = mobile ? undefined : "min-w-20";
  return <Modal title={currentOnly() ? t("update.releaseNotes") : summary()}
    open={update.dialogMode() !== null} onClose={update.closeDialog} locked={update.downloading()} width={672}>
    <Copy text={available() ? `v${update.version} → v${latestVersion()}` : `v${update.version}`} />
    <ReleaseNotes t={t} title={currentOnly() ? undefined : t("update.releaseNotes")} notes={notes()}
      ready={available() ? update.localizedNotesReady() : notes() !== null || !update.installedNotesLoading()} />
    <If when={available()?.canInstall === false}>
      <Copy small text={t("update.browserDownloadHint")} />
    </If>
    <If when={available()}><UpdateConnectionNotice updates={update} t={t} /></If>
    <If when={update.downloading()}><UpdateDownloadProgress t={t} updates={update} /></If>
    <If when={!currentOnly() && update.installFailed()}><SettingsNotice error text={t("update.installFailed")} /></If>
    <View class="flex-row flex-wrap items-center justify-end gap-2">
      <Action class={dialogActionClass} variant={available() ? "quiet" : "outline"}
        label={t(available() ? "update.later" : "connection.close")}
        disabled={update.downloading()} onPress={update.closeDialog} />
      <If when={!currentOnly() && update.status() === "failed"}>
        <Action class={dialogActionClass} variant="primary" label={t("update.retry")} onPress={update.checkInline} />
      </If>
      <If when={available()}>
        <Action class={dialogActionClass} variant="primary" busy={update.downloading()}
          label={installActionLabel()}
          disabled={update.checking() || update.downloading() || update.installBlocked()} onPress={() => void update.install()} />
      </If>
    </View>
  </Modal>;
}

function SettingsUpdateResult(props: { preferences: Preferences; updates: Updates }) {
  const { t, locale } = props.preferences;
  const update = props.updates;
  const result = () => update.status() === "available" || update.status() === "latest";
  const latestVersion = () => update.result()?.version ?? update.version;
  const notes = computed(() => displayedUpdateNotes(update, locale()));
  const installActionLabel = () => {
    if (update.downloading()) return t("update.updating");
    return t(update.result()?.canInstall === false ? "update.openDownloadPage" : "update.downloadAndInstall");
  };
  return <If when={result() || update.status() === "failed" || update.status() === "unconfigured" || update.installFailed()}>
    <View class="gap-3 px-4 pb-4">
      <If when={update.status() === "failed"}><SettingsNotice error text={t("update.failed")} /></If>
      <If when={update.status() === "unconfigured"}><SettingsNotice error text={t("update.sourceUnavailable")} /></If>
      <If when={result()}>
        <Text class="text-(length:--text-footnote) font-medium text-foreground">
          {t(update.status() === "available" ? "update.available" : "update.latest")} · v{latestVersion()}
        </Text>
        <ReleaseNotes t={t} title={t("update.releaseNotes")} notes={notes()}
          ready={update.result() ? update.localizedNotesReady() : notes() !== null || !update.installedNotesLoading()} />
      </If>
      <If when={update.result()}>
        <If when={update.result()?.canInstall === false}>
          <Copy small text={t("update.browserDownloadHint")} />
        </If>
        <UpdateConnectionNotice updates={update} t={t} />
        <Action class="self-start" variant="primary" busy={update.downloading()} label={installActionLabel()}
          disabled={update.checking() || update.downloading() || update.installBlocked()} onPress={() => void update.install()} />
      </If>
      <If when={update.downloading()}><UpdateDownloadProgress t={t} updates={update} /></If>
      <If when={update.installFailed()}><SettingsNotice error text={t("update.installFailed")} /></If>
    </View>
  </If>;
}

/** 设置页的诊断日志状态：健康度、缓存大小、清理与调试开关。桌面与手机设置共用。 */
export function createDiagnosticsSettings(initialized: Promise<void>) {
  const health = signal<DiagnosticHealth | null | undefined>(undefined);
  const logUnavailable = () => {
    const current = health();
    // 日志线程完成首次写入前，available 默认为 false，写入结果仍未知。
    return frontendLogUnavailable() || current === null || (current?.available === false && current.lastError !== null);
  };
  const size = signal<number | null>(null);
  const notice = signal<"readFailed" | "cleared" | "clearFailed" | "openFailed" | "debugFailed" | null>(null);
  const opening = signal(false);
  const clearing = signal(false);
  const debugBusy = signal(false);
  let healthTimer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;

  async function refreshHealth() {
    try {
      const result = await invoke<DiagnosticHealth>("diagnostic_health");
      if (!disposed) health.set(result);
    } catch (error) {
      if (!disposed) health.set(null);
      logError("diagnostics.health.failed", error);
    }
  }
  async function refreshSize() {
    try {
      const bytes = await invoke<number>("diagnostic_cache_bytes");
      if (!disposed) size.set(bytes);
      return true;
    } catch (error) {
      logError("diagnostics.size.failed", error);
      if (!disposed) size.set(null);
      return false;
    }
  }
  async function clear() {
    if (clearing()) return;
    clearing.set(true);
    notice.set(null);
    try {
      const bytes = await invoke<number>("clear_diagnostic_cache");
      if (!disposed) {
        size.set(bytes);
        notice.set("cleared");
      }
    } catch (error) {
      logError("diagnostics.clear.failed", error);
      // 部分文件删除失败时重新读取剩余大小，读取也失败就显示未知。
      if (!disposed) notice.set("clearFailed");
      await refreshSize();
    } finally { if (!disposed) clearing.set(false); }
  }
  async function debug(enabled: boolean) {
    if (debugBusy() || !health()) return;
    debugBusy.set(true);
    try {
      await invoke("set_diagnostic_debug", { enabled });
      const result = await invoke<DiagnosticHealth>("diagnostic_health");
      if (!disposed) health.set(result);
    } catch (error) {
      logError("diagnostics.debug.failed", error);
      if (!disposed) notice.set("debugFailed");
    } finally { if (!disposed) debugBusy.set(false); }
  }
  async function openFolder(runtimeLog = false) {
    if (opening()) return;
    opening.set(true);
    notice.set(null);
    try {
      await (runtimeLog ? SmartLink.openRuntimeLog() : SmartLink.openDiagnostics());
    }
    catch (error) {
      logError("diagnostics.open.failed", error);
      if (!disposed) notice.set("openFailed");
    } finally { if (!disposed) opening.set(false); }
  }

  function startDiagnosticsRefresh() {
    if (disposed) return;
    void refreshHealth();
    void refreshSize().then(ok => { if (!ok && !disposed) notice.set("readFailed"); });
    healthTimer = setInterval(() => void refreshHealth(), 3000);
  }
  void initialized.then(startDiagnosticsRefresh, startDiagnosticsRefresh);
  cleanup(() => { disposed = true; clearInterval(healthTimer); });
  return { health, logUnavailable, size, notice, opening, clearing, debugBusy, clear, debug, openFolder };
}

export function Settings(props: {
  preferences: Preferences; updates: Updates; initialized: Promise<void>; onHelp: (topic: HelpTopicId) => void; onOpenGallery?: () => void;
}) {
  const { t, locale } = props.preferences;
  const { health, logUnavailable, size, notice, opening, clearing, debugBusy, clear, debug, openFolder } = createDiagnosticsSettings(props.initialized);
  const notificationsOpen = signal(false);
  const help = () => helpContent[locale()];
  const languages = Object.entries(localeLabels).map(([value, title]) => ({ value, title }));

  return <View class="w-full max-w-2xl self-center gap-4">
    <Text class="text-xl font-semibold text-foreground" role="header" focusable
      ref={heading => heading.focus()}>{t("settings.title")}</Text>
    <SettingsGroup label={t("settings.general")}>
      <SettingsRow label={t("toolbar.language")}
        error={props.preferences.languageSaveFailed() ? t("settings.languageSaveFailed") : undefined}>
        {isLinux
          ? <RadioChoices label={t("toolbar.language")} value={locale()} items={languages} onChange={props.preferences.selectLocale} />
          : <View class="w-36"><Choice hideLabel label={t("toolbar.language")} value={locale()}
            items={languages} onChange={props.preferences.selectLocale} /></View>}
      </SettingsRow>
      <SettingsRow separated label={t("toolbar.theme")}
        error={props.preferences.themeSaveFailed() ? t("settings.themeSaveFailed") : undefined}>
        <View class="w-36"><Choice hideLabel label={t("toolbar.theme")} value={props.preferences.theme()}
          items={[
            { value: "system", title: t("toolbar.themeSystem") }, { value: "light", title: t("toolbar.themeLight") },
            { value: "dark", title: t("toolbar.themeDark") },
          ]} onChange={value => props.preferences.selectTheme(value as ThemeMode)} /></View>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup label={t("settings.notifications")}>
      <CollapsibleSection open={notificationsOpen()} content={
        <View class="border-t border-border pb-1">
          <Each of={notificationDeviceTypes}>{(device, index) => (
            <View class={index() > 0 ? "border-t border-border" : ""}>
              <Text role="header" class="px-4 pt-3 pb-0.5 text-xs font-semibold text-muted-foreground">{t(`settings.notifications.${device()}`)}</Text>
              <SettingsRow compact label={t("realtime.warning")}>
                <Toggle hideLabel label={`${t(`settings.notifications.${device()}`)} · ${t("realtime.warning")}`}
                  checked={props.preferences.notifications()[device()].warning}
                  onChange={enabled => void props.preferences.changeNotification(device(), "warning", enabled)} />
              </SettingsRow>
              <SettingsRow compact separated label={t("realtime.faultLabel")}>
                <Toggle hideLabel label={`${t(`settings.notifications.${device()}`)} · ${t("realtime.faultLabel")}`}
                  checked={props.preferences.notifications()[device()].fault}
                  onChange={enabled => void props.preferences.changeNotification(device(), "fault", enabled)} />
              </SettingsRow>
            </View>
          )}</Each>
          <If when={props.preferences.notificationSaveFailed()}>
            <View class="px-4 pb-3 pt-1">
              <SettingsNotice error text={t("settings.notificationsSaveFailed")} />
            </View>
          </If>
        </View>
      }>
        <View class={`flex-row items-center justify-between gap-6 border border-transparent px-4 py-3 hover:bg-muted active:bg-action-surface-pressed focus-visible:border-ring ${transitionColorsFast}`}
          style={{ minHeight: isWindows ? 60 : 56 }}
          role="button" accessible focusable accessibilityLabel={t("settings.notifications")}
          accessibilityState={{ expanded: notificationsOpen() }}
          onPress={() => notificationsOpen.update(value => !value)}>
          <Text class="text-sm font-semibold text-foreground">{t("settings.notifications")}</Text>
          <View class={transitionTransformBase} style={{ transform: [{ rotate: notificationsOpen() ? "270deg" : "180deg" }] }}>
            <AppIcon name="chevron-left" size={14} tone="muted" />
          </View>
        </View>
      </CollapsibleSection>
    </SettingsGroup>
    <SettingsGroup label={t("settings.cache")}>
      <SettingsRow label={t("settings.cache")}>
        <View class="flex-row items-center gap-3">
          <Text class="text-xs text-muted-foreground tabular-nums">{size() == null ? "--" : formatBytes(size()!)}</Text>
          <Action label={t("settings.openLogFolder")} disabled={opening()} onPress={() => void openFolder()} />
          <Action label={t(clearing() ? "settings.clearing" : "settings.clearCache")} variant="danger-outline"
            disabled={clearing() || !size()} onPress={() => void clear()} />
        </View>
      </SettingsRow>
      <SettingsRow separated label={t("settings.debugLogs")} hint={t("settings.debugLogsHint")}>
        <Toggle hideLabel label={t("settings.debugLogs")} checked={health()?.debugEnabled ?? false}
          disabled={debugBusy() || !health()} onChange={value => void debug(value)} />
      </SettingsRow>
      <If when={SmartLink.hasRuntimeLog()}>
        <NavigationRow separated label={t("settings.runtimeLog")} disabled={opening()} onPress={() => void openFolder(true)} />
      </If>
      <If when={Boolean(props.onOpenGallery && health()?.debugEnabled)}>
        <NavigationRow separated label={locale() === "zh-CN" ? "界面组件展示" : "UI Component Gallery"}
          onPress={() => props.onOpenGallery?.()} />
      </If>
      <If when={logUnavailable() || !!health()?.droppedEvents || notice() !== null}>
        <View class="gap-3 px-4 pb-3">
          <If when={logUnavailable()}>
            <SettingsNotice error text={t("settings.logUnavailable")} />
          </If>
          <If when={health()?.droppedEvents}>{count => (
            <SettingsNotice error text={t("settings.logDropped", { count: count() })} />
          )}</If>
          <If when={notice()}>{message => <SettingsNotice error={message() !== "cleared"} text={t(`settings.${message()}`)} />}</If>
        </View>
      </If>
    </SettingsGroup>
    <SettingsGroup label={t("settings.updates")}>
      <SettingsRow label={t("settings.updates")} hint={`v${props.updates.version}`}>
        <View class="flex-row gap-2">
          <Action label={t("update.releaseNotes")} disabled={props.updates.downloading()} onPress={props.updates.showReleaseNotes} />
          <Action label={t(props.updates.checking() ? "update.checking" : "toolbar.checkUpdates")}
            disabled={props.updates.version === "--" || props.updates.checking() || props.updates.downloading()}
            onPress={props.updates.checkInline} />
        </View>
      </SettingsRow>
      <SettingsUpdateResult preferences={props.preferences} updates={props.updates} />
    </SettingsGroup>
    <SettingsGroup label={help().title}>
      <Each of={["start", "troubleshooting", "support"] as const}>{(topic, index) =>
        <NavigationRow separated={index() > 0} label={topic() === "start" ? help().title : help().topics[topic()].title}
          onPress={() => props.onHelp(topic())} />}
      </Each>
    </SettingsGroup>
    <SettingsGroup label={t("toolbar.about")}>
      <SettingsRow label={aboutAppName()} hint={t("about.version", { version: props.updates.version })}>
        <Image src={aboutIcon} class="size-9 object-contain" accessible={false} />
      </SettingsRow>
      <View class="px-4 pb-4" selectable>
        <Text class="py-1.5 text-(length:--text-footnote) text-foreground">{t("about.company")}</Text>
        <Each of={["phone", "website", "email"] as const}>{field => (
          <View class="flex-row items-baseline gap-4 py-1.5">
            <Text class="w-20 shrink-0 text-(length:--text-footnote) text-muted-foreground">{t(`about.${field()}`)}</Text>
            <Text class="min-w-0 flex-1 text-(length:--text-footnote) text-foreground">{companyContact[field()]}</Text>
          </View>
        )}</Each>
      </View>
    </SettingsGroup>
  </View>;
}

export function SettingsGroup(props: { label: string; children?: JSX.Element }) {
  const frame = isIos
    ? "rounded-(--radius-settings) bg-card"
    : "rounded-(--radius-settings) border border-border bg-card";
  return <View role="group" accessibilityLabel={props.label}
    class={`shrink-0 overflow-hidden ${frame}`} style={continuousCornerStyle}>
    {props.children}
  </View>;
}

export function SettingsRow(props: { label: string; hint?: string; error?: string; children?: JSX.Element; separated?: boolean; compact?: boolean }) {
  const height = () => props.compact ? 44 : isWindows ? 60 : 56;
  return <View>
    <If when={props.separated}>
      <View class="absolute right-0 top-0 h-px bg-border" style={{ left: isIos ? 16 : 0 }} accessible={false} />
    </If>
    <View class={`flex-row items-center justify-between gap-6 px-4 ${props.compact ? "py-2" : "py-3"}`}
      style={{ minHeight: height() }}>
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-sm text-foreground">{props.label}</Text>
        <If when={props.hint}>{hint => <Copy small text={hint()} />}</If>
        <If when={props.error}>{error => <SettingsNotice error text={error()} />}</If>
      </View>
      {props.children}
    </View>
  </View>;
}

export function SettingsNotice(props: { error?: boolean; text: string }) {
  return <Text role={props.error ? "alert" : undefined}
    class={`text-xs ${props.error ? "text-destructive" : "text-muted-foreground"}`}>{props.text}</Text>;
}

export function aboutAppName(): string {
  return appInfo().name ?? "TSYD SmartLink";
}

export function aboutContactLines(t: Translate): string[] {
  return [t("about.company"), companyContact.website, `${companyContact.phone} · ${companyContact.email}`];
}

export function About(props: { open: boolean; onClose: () => void; preferences: Preferences; version: string }) {
  const { t } = props.preferences;
  return <Modal title={t("toolbar.about")} open={props.open} onClose={props.onClose} width={360}>
    <Scroll class="min-h-0 shrink">
      <View class="items-center gap-3" selectable>
        <Image src={aboutIcon} class="size-16 object-contain" accessible={false} />
        <View class="items-center gap-1">
          <Text class="text-center text-xl font-semibold text-foreground">{aboutAppName()}</Text>
          <Text class="text-center text-sm tabular-nums text-foreground">{t("about.version", { version: props.version })}</Text>
        </View>
        <View class="w-full items-center">
          <Each of={aboutContactLines(t)}>{line => (
            <Text class="max-w-full text-center text-sm leading-5 text-foreground">{line()}</Text>
          )}</Each>
        </View>
      </View>
    </Scroll>
    <View class="shrink-0 flex-row justify-end"><Action label={t("connection.close")} variant="primary" onPress={props.onClose} /></View>
  </Modal>;
}

type ContactField = keyof typeof companyContact;

export function HelpWindow(props: {
  topic: HelpTopicId | null;
  setTopic: (topic: HelpTopicId | null) => void;
  preferences: Preferences;
  openRequest?: number;
}) {
  const { locale } = props.preferences;
  const content = () => helpContent[locale()];
  const topic = () => content().topics[props.topic ?? "start"];
  // NSH 会在 open 的依赖更新时重建窗口，主题切换只需要更新正文和目录。
  const isOpen = computed(() => props.topic !== null);
  const narrow = signal(false);
  let article: ScrollRef | undefined;
  const sidebarClass = macosLiquidGlass
    ? "m-2 rounded-(--radius-workspace) bg-transparent"
    : isMacos
      ? "border-r border-border bg-transparent"
      : `border-r border-border ${isWindows ? "bg-chrome-fill" : "bg-sidebar"}`;
  const topics = computed(() => helpTopicIds.map(id => ({ id, label: content().topics[id].title })));

  function navigate(id: HelpTopicId) {
    if (props.topic === id) article?.scrollTo({ y: 0, animated: false });
    props.setTopic(id);
  }
  effect(() => {
    // 菜单可以在窗口已打开时再次请求同一个主题，正文也应回到顶部。
    void props.openRequest;
    void props.topic;
    article?.scrollTo({ y: 0, animated: false });
  });

  return <Window id="help" open={isOpen()} title={content().title}
    defaultSize={{ width: 900, height: 660 }} minSize={{ width: 640, height: 420 }} defaultPosition="center"
    backdrop={windowsMicaBackdrop}
    ref={window => { narrow.set((window.state()?.contentBounds.size.width ?? 900) <= 700); window.focus(); }}
    onBoundsChange={({ bounds }) => narrow.set(bounds.size.width <= 700)}
    onOpenChange={event => { if (!event.open) props.setTopic(null); }}>
    <View class={`flex-row min-h-0 flex-1 ${macosLiquidGlass ? "bg-workspace" : windowsChromeFillClass(props.preferences.theme())}`}>
      <Scroll class={`shrink-0 ${sidebarClass}`}
        macos={macosSidebarBackdrop}
        style={{
          width: narrow() ? 160 : 196,
          ...(macosLiquidGlass ? { glassEffect: "regular", borderCurve: "continuous" } : undefined),
        }}
        contentClass="px-2.5 py-3">
        <SidebarTabs label={content().contents} items={topics()} value={props.topic ?? "start"} onChange={navigate} />
      </Scroll>
      <Scroll class="min-w-0 flex-1 border border-transparent bg-workspace focus-visible:border-ring" focusable
        role="region" accessibilityLabel={topic().title} ref={scroll => { article = scroll; }}
        contentClass={narrow() ? "p-5" : "px-8 pb-10 pt-7"}>
        <HelpArticle topic={props.topic ?? "start"} openRequest={props.openRequest} narrow={narrow()} preferences={props.preferences} />
      </Scroll>
    </View>
  </Window>;
}

/** 一个帮助主题的正文；桌面帮助窗口与手机帮助页共用。 */
export function HelpArticle(props: { topic: HelpTopicId; narrow: boolean; preferences: Preferences; openRequest?: number }) {
  const { locale, t } = props.preferences;
  const content = () => helpContent[locale()];
  const topic = () => content().topics[props.topic];
  const copying = signal(false);
  const copyResult = signal<{ field: ContactField; ok: boolean } | null>(null);
  let navigation = 0;
  effect(() => {
    void props.openRequest;
    void props.topic;
    navigation += 1;
    copyResult.set(null);
  });

  async function copyContact(field: ContactField) {
    if (copying()) return;
    const startedAt = navigation;
    copying.set(true);
    copyResult.set(null);
    try {
      const result = await Clipboard.writeText(companyContact[field]);
      if (result === "failed") throw new Error("Clipboard write failed");
      if (result === "written" && startedAt === navigation) copyResult.set({ field, ok: true });
    } catch (error) {
      logError("help.copy.failed", error);
      if (startedAt === navigation) copyResult.set({ field, ok: false });
    } finally { copying.set(false); }
  }

  const articleText = platform.desktop ? "text-(length:--text-footnote)" : "text-(length:--text-control)";
  return <View selectable>
    <Text class="text-xl font-semibold text-foreground" role="header">{topic().title}</Text>
    <Text class={`mt-2.5 ${articleText} leading-relaxed text-muted-foreground`}>{topic().intro}</Text>
    <If when={props.topic === "support"}>
      <View class="mt-5">
        <Each of={["phone", "email", "website"] as const}>{field => (
          <View class={`py-2 ${props.narrow ? "gap-1" : "flex-row items-center gap-2.5"}`}>
            <Text class={`text-(length:--text-footnote) text-muted-foreground ${props.narrow ? "" : "w-16 shrink-0"}`}>{content()[field()]}</Text>
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <Text class={`min-w-0 flex-1 ${articleText} text-foreground`}>{companyContact[field()]}</Text>
              <Action size="sm" class={platform.desktop ? "min-w-14" : undefined}
                label={t(copyResult()?.ok && copyResult()?.field === field() ? "common.copied" : "common.copy")}
                accessibilityLabel={`${t("common.copy")} ${content()[field()]}`} disabled={copying()}
                onPress={() => void copyContact(field())} />
            </View>
          </View>
        )}</Each>
        <View class="mt-1.5 min-h-6">
          <If when={copyResult()}>{result => <SettingsNotice error={!result().ok}
            text={result().ok ? `${content()[result().field]} · ${t("common.copied")}` : content().copyFailed} />}</If>
        </View>
      </View>
    </If>
    <Each of={topic().sections} key={section => section.title}>{section => (
      <View class="mt-6 gap-1.5" role="group" accessibilityLabel={section().title}>
        <Text class={`${platform.desktop ? "text-sm" : "text-base"} font-semibold text-foreground`} role="header">{section().title}</Text>
        <Each of={section().paragraphs ?? []}>{text => (
          <Text class={`${articleText} leading-relaxed text-foreground`}>{text()}</Text>
        )}</Each>
        <Each of={section().steps ?? []}>{(step, index) => (
          <View class="flex-row gap-1.5 pl-1">
            <Text class={`w-4 shrink-0 text-right ${articleText} leading-relaxed text-foreground`}>{`${index() + 1}.`}</Text>
            <Text class={`min-w-0 flex-1 ${articleText} leading-relaxed text-foreground`}>{step()}</Text>
          </View>
        )}</Each>
      </View>
    )}</Each>
  </View>;
}
