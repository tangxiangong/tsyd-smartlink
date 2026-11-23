import { Clipboard, Image, Scroll, Text, View, appInfo, cleanup, computed, effect, openUrl, platform, resource, signal, type Accessor, type JSX, type ScrollRef } from "nsh";
import { Window } from "nsh/desktop";
import { AlertDialog, Collapsible, Progress, Tab, Tabs, TextView } from "nsh/base";
import { checkForUpdate, downloadUpdate, installAndRestart, shellInfo, type AppUpdate, type UpdateProgress } from "nsh/updater";
import { SmartLink } from "tsyd-smartlink/native";
import applicationIcon from "../assets/icons/icon.png";
import brandLogo from "../shared/assets/logo.png";
import { companyContact, helpContent, helpTopicIds, type HelpTopicId } from "./lib/help-content";
import { localeLabels, type Locale } from "./lib/i18n";
import { formatBytes } from "./lib/log-storage";
import { notificationDeviceTypes } from "./lib/notification-settings";
import { releaseNotesForDisplay } from "./lib/release-notes";
import { flushRuntimeLogs, frontendLogUnavailable, logError, type DiagnosticHealth } from "./lib/runtime-log";
import { invoke } from "./lib/runtime-host";
import type { ThemeMode } from "./lib/types";
import type { Preferences, Translate } from "./preferences";
import { macosLiquidGlass } from "./ui/appearance";
import { Action, Badge, Choice, Copy, Modal, NavigationRow, RadioChoices, Toggle } from "./ui/controls";
import { AppIcon } from "./ui/AppIcon";

const startupCheckDelay = 8000;
const checkInterval = 6 * 60 * 60_000;
type UpdateStatus = "available" | "latest" | "failed" | "unconfigured";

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
  const version = appInfo().version ?? "--";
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

  async function fetchUpdate() {
    checking.set(true);
    try {
      if (!shellInfo().version) {
        if (manualCheck) status.set("unconfigured");
        return { status: "unconfigured", manual: manualCheck } as const;
      }
      const locale = preferences.locale();
      const update = await checkForUpdate({ locale });
      selectedUpdate.set(update ? { update, locale } : null);
      const next = update ? "available" : "latest";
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
    pendingCheck ??= fetchUpdate().finally(() => {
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
  const initial = setTimeout(() => void check(false), startupCheckDelay);
  const periodic = setInterval(() => void check(false), checkInterval);
  cleanup(() => { clearTimeout(initial); clearInterval(periodic); });
  effect(() => {
    const selected = selectedUpdate();
    if ((dialogMode() === "check" || settingsActive()) && selected && selected.locale !== preferences.locale()
      && !checking() && !downloading()) void requestCheck(true);
  });
  return {
    result, localizedNotes, localizedNotesReady, checking, downloading, installing, status, dialogMode, installFailed, progress, version,
    online, installBlocked, check, checkInline, install,
    bundledNotes, dialog: () => dialogMode() !== null || menuAlertOpen(),
    showReleaseNotes: () => { if (!downloading()) dialogMode.set("notes"); },
    closeDialog: () => dialogMode.set(null),
  };
}

export type Updates = ReturnType<typeof createUpdates>;

function ReleaseNotesPanel(props: { version: string; notes: string | null; ready: boolean; t: Translate }) {
  return <View class="shrink-1 overflow-hidden rounded-(--radius-card) border border-border bg-surface-muted">
    <View class="flex-row items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
      <View class="min-w-0 flex-row items-center gap-2">
        <View class="size-7 shrink-0 items-center justify-center rounded-(--radius-field) bg-primary/10">
          <AppIcon name="update" size={16} tone="primary" />
        </View>
        <Text class="text-sm font-extrabold text-foreground" role="header">{props.t("update.releaseNotes")}</Text>
      </View>
      <Badge label={`v${props.version}`} />
    </View>
    <If when={props.ready}>
      <Scroll class="max-h-56 shrink" contentClass="px-4 py-3">
        <TextView selectable markdown={props.notes || props.t("update.noReleaseNotes")} options={{ html: false, math: false }}
          classes={{
            root: "text-sm leading-6 text-foreground/75", heading: "mt-3 mb-1 font-bold text-foreground",
            heading1: "text-base", heading2: "text-sm", heading3: "text-sm", paragraph: "my-2",
            link: "text-primary", code: "rounded-sm bg-muted px-1 font-mono"
          }}
          onLinkPress={event => { if (/^https?:\/\//i.test(event.url)) void openUrl(event.url); }} />
      </Scroll>
    </If>
  </View>;
}

function UpdateDownloadProgress(props: { updates: Updates; t: Translate }) {
  const received = () => props.updates.progress()?.received ?? null;
  const total = () => props.updates.progress()?.total ?? null;
  const percent = () => {
    const length = total();
    return !props.updates.installing() && length !== null && length > 0 ? Math.min(100, Math.round(100 * (received() ?? 0) / length)) : null;
  };
  const label = () => props.t(props.updates.installing() ? "update.installing" : "update.downloading");
  const bytes = () => {
    const length = total();
    const size = (props.updates.installing() ? length : null) ?? received();
    return size === null ? null : `${formatBytes(size)}${length !== null ? ` / ${formatBytes(length)}` : ""}`;
  };
  return <View class="gap-2">
    <Text class="text-[13px] text-foreground">{label()}{percent() !== null ? ` ${percent()}%` : ""}</Text>
    <Progress accessibilityLabel={label()} value={percent() ?? undefined} indeterminate={percent() === null}
      trackClass="h-1.5 overflow-hidden rounded-full bg-border"
      indicatorClass={`h-full rounded-full bg-primary ${percent() === null ? "w-1/4 animate-pulse motion-reduce:animate-none" : ""}`} />
    <If when={bytes()}>{size => <Text class="text-[13px] text-muted-foreground tabular-nums">{size()}</Text>}</If>
  </View>;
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
    : releaseNotesForDisplay(updates.bundledNotes()?.[locale]);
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
      case "available": return `${t("update.available")} · v${latestVersion()}`;
      case "latest": return `${t("update.latest")} · v${latestVersion()}`;
      case "failed": return t("update.failed");
      case "unconfigured": return t("update.sourceUnavailable");
      default: return t("toolbar.checkUpdates");
    }
  };
  const dialogActionClass = platform.os === "windows" ? "min-w-20" : "h-7 min-w-[72px]";
  return <Modal title={currentOnly() ? t("update.releaseNotes") : summary()}
    open={update.dialogMode() !== null} onClose={update.closeDialog} locked={update.downloading()} width={672}>
    <If when={!currentOnly()}>
      <Copy text={available() ? `v${update.version} → v${latestVersion()}` : `v${update.version}`} />
    </If>
    <ReleaseNotesPanel t={t} version={latestVersion()} notes={notes()}
      ready={available() ? update.localizedNotesReady() : !update.bundledNotes.loading()} />
    <If when={available()}><UpdateConnectionNotice updates={update} t={t} /></If>
    <If when={update.downloading()}><UpdateDownloadProgress t={t} updates={update} /></If>
    <If when={!currentOnly() && update.installFailed()}><SettingsNotice error text={t("update.installFailed")} /></If>
    <View class="flex-row flex-wrap items-center justify-end gap-2">
      <Action class={dialogActionClass} label={t(available() ? "update.later" : "connection.close")}
        disabled={update.downloading()} onPress={update.closeDialog} />
      <If when={!currentOnly() && update.status() === "failed"}>
        <Action class={dialogActionClass} label={t("update.retry")} onPress={update.checkInline} />
      </If>
      <If when={available()}>
        <Action class={dialogActionClass} label={t(update.downloading() ? "update.updating" : "update.downloadAndInstall")}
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
  return <If when={result() || update.status() === "failed" || update.status() === "unconfigured" || update.installFailed()}>
    <View class="gap-3 px-4 pb-4">
      <If when={update.status() === "failed"}><SettingsNotice error text={t("update.failed")} /></If>
      <If when={update.status() === "unconfigured"}><SettingsNotice error text={t("update.sourceUnavailable")} /></If>
      <If when={result()}>
        <Text class="text-[13px] text-foreground">
          {t(update.status() === "available" ? "update.available" : "update.latest")} · v{latestVersion()}
        </Text>
        <ReleaseNotesPanel t={t} version={latestVersion()} notes={notes()}
          ready={update.result() ? update.localizedNotesReady() : !update.bundledNotes.loading()} />
      </If>
      <If when={update.result()}>
        <UpdateConnectionNotice updates={update} t={t} />
        <Action class="self-start" variant="primary" label={t(update.downloading() ? "update.updating" : "update.downloadAndInstall")}
          disabled={update.checking() || update.downloading() || update.installBlocked()} onPress={() => void update.install()} />
      </If>
      <If when={update.downloading()}><UpdateDownloadProgress t={t} updates={update} /></If>
      <If when={update.installFailed()}><SettingsNotice error text={t("update.installFailed")} /></If>
    </View>
  </If>;
}

/** 设置页的诊断日志状态：健康度、缓存大小、清理与调试开关。桌面与手机设置共用。 */
export function createDiagnosticsSettings() {
  const health = signal<DiagnosticHealth | null>(null);
  const size = signal<number | null>(null);
  const notice = signal<"readFailed" | "cleared" | "clearFailed" | "openFailed" | "debugFailed" | null>(null);
  const opening = signal(false);
  const clearing = signal(false);
  const debugBusy = signal(false);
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
  async function openFolder() {
    if (opening()) return;
    opening.set(true);
    notice.set(null);
    try { await SmartLink.openDiagnostics(); }
    catch (error) {
      logError("diagnostics.open.failed", error);
      if (!disposed) notice.set("openFailed");
    } finally { if (!disposed) opening.set(false); }
  }

  void refreshHealth();
  void refreshSize().then(ok => { if (!ok && !disposed) notice.set("readFailed"); });
  const timer = setInterval(() => void refreshHealth(), 3000);
  cleanup(() => { disposed = true; clearInterval(timer); });
  return { health, size, notice, opening, clearing, debugBusy, clear, debug, openFolder };
}

export function Settings(props: {
  preferences: Preferences; updates: Updates; onHelp: (topic: HelpTopicId) => void; windowContent?: boolean;
}) {
  const { t, locale } = props.preferences;
  const { health, size, notice, opening, clearing, debugBusy, clear, debug, openFolder } = createDiagnosticsSettings();
  const notificationsOpen = signal(false);
  const help = () => helpContent[locale()];
  const languages = Object.entries(localeLabels).map(([value, title]) => ({ value, title }));

  return <View class="w-full max-w-[704px] self-center gap-4">
    <If when={!props.windowContent}>
      <Text class="text-xl font-semibold text-foreground" role="header" focusable
        ref={heading => heading.focus()}>{t("settings.title")}</Text>
    </If>
    <SettingsGroup label={t("settings.general")}>
      <SettingsRow label={t("toolbar.language")}>
        {platform.os === "linux"
          ? <RadioChoices label={t("toolbar.language")} value={locale()} items={languages} onChange={props.preferences.selectLocale} />
          : <View class="w-36"><Choice hideLabel label={t("toolbar.language")} value={locale()}
            items={languages} onChange={props.preferences.selectLocale} /></View>}
      </SettingsRow>
      <SettingsRow separated label={t("toolbar.theme")}>
        <View class="w-36"><Choice hideLabel label={t("toolbar.theme")} value={props.preferences.theme()}
          items={[
            { value: "system", title: t("toolbar.themeSystem") }, { value: "light", title: t("toolbar.themeLight") },
            { value: "dark", title: t("toolbar.themeDark") },
          ]} onChange={value => props.preferences.selectTheme(value as ThemeMode)} /></View>
      </SettingsRow>
    </SettingsGroup>
    <SettingsGroup label={t("settings.notifications")}>
      <Collapsible open={notificationsOpen()} content={
        <View class="gap-3 px-4 pb-3">
          <Each of={notificationDeviceTypes}>{device => (
            <View class="overflow-hidden rounded-(--radius-field) border border-border">
              <Text role="header" class="px-3 pt-2 text-sm font-semibold text-foreground">{t(`settings.notifications.${device()}`)}</Text>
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
            <SettingsNotice error text={t("settings.notificationsSaveFailed")} />
          </If>
        </View>
      }>
        <View class="flex-row items-center justify-between gap-6 border border-transparent px-4 py-3 hover:bg-muted focus-visible:border-ring"
          style={{ minHeight: platform.os === "windows" ? 60 : 56 }}
          role="button" accessibilityLabel={t("settings.notifications")}
          accessibilityState={{ expanded: notificationsOpen() }}
          onPress={() => notificationsOpen.update(value => !value)}>
          <Text class="text-sm font-semibold text-foreground">{t("settings.notifications")}</Text>
          <View class="transition-transform duration-150 motion-reduce:transition-none" style={{ transform: [{ rotate: notificationsOpen() ? "270deg" : "180deg" }] }}>
            <AppIcon name="chevron-left" size={14} tone="muted" />
          </View>
        </View>
      </Collapsible>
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
      <If when={!health()?.available || frontendLogUnavailable() || !!health()?.droppedEvents || notice() !== null}>
        <View class="gap-3 px-4 pb-3">
          <If when={!health()?.available || frontendLogUnavailable()}>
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
      <SettingsRow label={t("toolbar.about")} hint={`${t("app.name")} · v${props.updates.version}`}>
        <Image src={brandLogo} class="h-9 w-20 object-contain" accessibilityLabel={t("app.logoAlt")} />
      </SettingsRow>
      <View class="px-4 pb-4" selectable>
        <Each of={["phone", "website", "email"] as const}>{field => (
          <View class="flex-row items-baseline gap-4 py-[6px]">
            <Text class="w-20 shrink-0 text-[13px] text-muted-foreground">{t(`about.${field()}`)}</Text>
            <Text class="min-w-0 flex-1 text-[13px] text-foreground">{companyContact[field()]}</Text>
          </View>
        )}</Each>
      </View>
    </SettingsGroup>
  </View>;
}

export function SettingsGroup(props: { label: string; children?: JSX.Element }) {
  const radius = platform.os === "windows" ? "rounded-sm" : "rounded-(--radius-settings)";
  return <View role="group" accessibilityLabel={props.label}
    class={`shrink-0 overflow-hidden ${radius} border border-border bg-surface`}>
    {props.children}
  </View>;
}

export function SettingsRow(props: { label: string; hint?: string; children?: JSX.Element; separated?: boolean; compact?: boolean }) {
  const height = () => props.compact ? 44 : platform.os === "windows" ? 60 : 56;
  return <View class={`flex-row items-center justify-between gap-6 px-4 ${props.compact ? "py-2" : "py-3"} ${props.separated ? "border-t border-border" : ""}`}
    style={{ minHeight: height() }}>
    <View class="min-w-0 flex-1 gap-1">
      <Text class="text-sm text-foreground">{props.label}</Text>
      <If when={props.hint}>{hint => <Copy small text={hint()} />}</If>
    </View>
    {props.children}
  </View>;
}

export function SettingsNotice(props: { error?: boolean; text: string }) {
  return <Text role={props.error ? "alert" : undefined}
    class={`text-xs ${props.error ? "text-destructive" : "text-muted-foreground"}`}>{props.text}</Text>;
}

export function About(props: { open: boolean; onClose: () => void; preferences: Preferences }) {
  const { t } = props.preferences;
  const app = appInfo();
  return <Modal title={t("toolbar.about")} open={props.open} onClose={props.onClose} width={360}>
    <View class="items-center gap-2" selectable>
      <Image src={applicationIcon} class="size-16 object-contain" accessible={false} />
      <Text class="text-center text-lg font-bold text-foreground">{app.name ?? "TSYD SmartLink"}</Text>
      <Text class="text-center text-sm text-muted-foreground">{`v${app.version ?? "--"}`}</Text>
      <View class="mt-2 items-center gap-1">
        <Text class="text-center text-xs text-muted-foreground">通盛易达</Text>
        <Text class="text-center text-xs text-muted-foreground">{companyContact.website}</Text>
        <Text class="text-center text-xs text-muted-foreground">{`${companyContact.phone} · ${companyContact.email}`}</Text>
      </View>
    </View>
    <View class="flex-row justify-end"><Action label={t("connection.close")} onPress={props.onClose} /></View>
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
  const windows = platform.os === "windows";
  const hasWindowMaterial = windows || platform.os === "macos";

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
    backdrop={hasWindowMaterial ? "window" : undefined}
    ref={window => { narrow.set((window.state()?.contentBounds.size.width ?? 900) <= 700); window.focus(); }}
    onBoundsChange={({ bounds }) => narrow.set(bounds.size.width <= 700)}
    onOpenChange={event => { if (!event.open) props.setTopic(null); }}>
    <View class="flex-row min-h-0 flex-1">
      <Scroll class={`shrink-0 border-r border-border ${macosLiquidGlass ? "bg-transparent" : hasWindowMaterial ? "bg-chrome-fill" : "bg-sidebar"}`}
        style={{ width: narrow() ? 160 : 190, glassEffect: macosLiquidGlass ? "regular" : undefined }}
        contentClass="px-[10px] py-[14px]">
        <Tabs class="gap-0.5" accessibilityLabel={content().contents}>
          <Each of={helpTopicIds}>{id => (
            <Tab selected={props.topic === id()} onPress={() => navigate(id())}
              class={`relative min-h-[30px] w-full flex-row items-center border border-transparent px-[10px] py-1.5 hover:bg-muted selected:bg-sidebar-accent focus-visible:border-ring ${windows ? "rounded-[3px]" : "rounded-[5px]"}`}>
              <If when={windows && props.topic === id()}>
                <View class="absolute bottom-0 left-0 top-0 w-[3px] bg-primary" accessible={false} />
              </If>
              <Text class={`min-w-0 text-[13px] text-foreground ${props.topic === id() ? "font-semibold" : "font-normal"}`}>
                {content().topics[id()].title}
              </Text>
            </Tab>
          )}</Each>
        </Tabs>
      </Scroll>
      <Scroll class="min-w-0 flex-1 border border-transparent bg-background focus-visible:border-ring" focusable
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
      await Clipboard.writeText(companyContact[field]);
      if (startedAt === navigation) copyResult.set({ field, ok: true });
    } catch (error) {
      logError("help.copy.failed", error);
      if (startedAt === navigation) copyResult.set({ field, ok: false });
    } finally { copying.set(false); }
  }

  return <View selectable>
    <Text class="text-[22px] font-semibold text-foreground" role="header">{topic().title}</Text>
    <Text class={`mt-[10px] ${props.narrow && !platform.desktop ? "text-[15px]" : "text-[13px]"} leading-relaxed text-muted-foreground`}>{topic().intro}</Text>
    <If when={props.topic === "support"}>
      <View class="mt-5">
        <Each of={["phone", "email", "website"] as const}>{field => (
          <View class={`py-2 ${props.narrow ? "gap-1" : "flex-row items-center gap-2.5"}`}>
            <Text class={`text-[13px] text-muted-foreground ${props.narrow ? "" : "w-16 shrink-0"}`}>{content()[field()]}</Text>
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <Text class={`min-w-0 flex-1 ${platform.desktop ? "text-[13px]" : "text-[15px]"} text-foreground`}>{companyContact[field()]}</Text>
              <Action class={platform.desktop ? "h-6 min-w-14 px-2.5" : undefined}
                label={t(copyResult()?.ok && copyResult()?.field === field() ? "common.copied" : "common.copy")}
                accessibilityLabel={`${t("common.copy")} ${content()[field()]}`} disabled={copying()}
                onPress={() => void copyContact(field())} />
            </View>
          </View>
        )}</Each>
        <View class="mt-1.5 min-h-[22px]">
          <If when={copyResult()}>{result => <SettingsNotice error={!result().ok}
            text={result().ok ? `${content()[result().field]} · ${t("common.copied")}` : content().copyFailed} />}</If>
        </View>
      </View>
    </If>
    <Each of={topic().sections} key={section => section.title}>{section => (
      <View class="mt-6 gap-1.5" role="group" accessibilityLabel={section().title}>
        <Text class={`${platform.desktop ? "text-sm" : "text-base"} font-semibold text-foreground`} role="header">{section().title}</Text>
        <Each of={section().paragraphs ?? []}>{text => (
          <Text class={`${platform.desktop ? "text-[13px]" : "text-[15px]"} leading-relaxed text-foreground`}>{text()}</Text>
        )}</Each>
        <Each of={section().steps ?? []}>{(step, index) => (
          <View class="flex-row gap-1.5 pl-1">
            <Text class={`w-4 shrink-0 text-right ${platform.desktop ? "text-[13px]" : "text-[15px]"} leading-relaxed text-foreground`}>{`${index() + 1}.`}</Text>
            <Text class={`min-w-0 flex-1 ${platform.desktop ? "text-[13px]" : "text-[15px]"} leading-relaxed text-foreground`}>{step()}</Text>
          </View>
        )}</Each>
      </View>
    )}</Each>
  </View>;
}
