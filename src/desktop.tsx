import {
  LayoutAnimation, Overlay, Scroll, Text, View, cleanup, computed, effect, keymap, platform, reduceMotion, signal,
} from "nsh";
import { Application, Menu, Window, currentWindow } from "nsh/desktop";
import { Dialog } from "nsh/base";
import { DesktopShell, SidebarDevice } from "tsyd-smartlink/native";
import logo from "../shared/assets/logo.png";
import { createAlarms, AlarmHistory, AlarmNotices } from "./alarms";
import { createCheckpoints } from "./checkpoints";
import { ConnectionFlow, type PairingTarget } from "./connection";
import { DeviceScreen, type DeviceExport } from "./device";
import { probeHostLinkCapabilities, type HostLinkCapabilities } from "./lib/host-capabilities";
import { logError, logRuntime, flushRuntimeLogs } from "./lib/runtime-log";
import { userFacingErrorText } from "./lib/user-facing-error";
import { ExportStatus } from "./logs";
import { Overview } from "./overview";
import { createPreferences } from "./preferences";
import { createRuntime } from "./runtime";
import { createUpdates, Settings, HelpWindow, About, UpdateDialog } from "./settings";
import { helpContent, type HelpTopicId } from "./lib/help-content";
import { compactDialogBackdropClass, compactDialogSurfaceClass, compactDialogTextClass, floatingSurfaceStyle } from "./ui/appearance";
import { Action, Notice } from "./ui/controls";
import { AppIcon, appIconAsset, deviceIcon } from "./ui/AppIcon";
import { createWorkspace } from "./workspace";

/** 负责窗口、全局导航及视图生命周期。设备服务和用户偏好各自拥有状态。 */
export function SmartLinkDesktop() {
  const preferences = createPreferences();
  const { t, locale } = preferences;
  const client = createRuntime();
  const checkpoints = createCheckpoints();
  const ready = Promise.allSettled([client.initialize(), checkpoints.initialize(), preferences.initialize()])
    .then(results => {
      for (const result of results) {
        if (result.status === "rejected") logError("startup.failed", result.reason);
      }
      logRuntime("started", { language: locale(), platformView: client.platformView() });
    });
  const workspace = createWorkspace(locale, checkpoints, ready);
  const alarmSource = () => workspace.activePage() === "device" ? workspace.activeSessionId() : null;
  const alarms = createAlarms(workspace.allAlarmSources, preferences, workspace.activePage, alarmSource);
  const online = computed(() => workspace.visibleSessions().filter(session => session.connectionState === "connected").length);
  const adding = signal(false);
  const quitRequested = signal(false);
  const macSettingsOpen = signal(false);
  const updates = createUpdates(preferences, online, () => macSettingsOpen() || workspace.activePage() === "settings",
    () => quitRequested() || adding() || workspace.isConnecting() || workspace.disconnectingSessionId() !== null);
  const initialPairing = signal<PairingTarget | null>(null);
  const aboutOpen = signal(false);
  const help = signal<HelpTopicId | null>(null);
  const helpRequest = signal(0);
  const capabilities = signal<HostLinkCapabilities | null>(null);
  const forget = signal<{ id: string; name: string; reopenDevices: boolean } | null>(null);
  const forgetting = signal(false);
  const forgetError = signal("");
  const exports = signal<DeviceExport[]>([]);
  const deviceHeaderBottom = signal(0);
  let shutdown: Promise<void> | undefined;
  let capabilityRequest = 0;

  const win = currentWindow();
  const mac = platform.os === "macos";
  if (mac) {
    win.set({ titleBar: { style: "hidden", height: 56, controlsOffset: { x: 16, y: 22 } } });
  }
  effect(() => win.set({ title: t("app.title") }));
  void ready.then(() => { if (capabilityRequest === 0) return refreshCapabilities(); });

  async function refreshCapabilities() {
    if (quitRequested()) return;
    // 连续打开和关闭时，只接纳最后一次探测，避免过期结果改变当前连接方式。
    const request = ++capabilityRequest;
    const result = await probeHostLinkCapabilities();
    if (request === capabilityRequest && !quitRequested()) capabilities.set(result);
  }

  function openAdd(initial?: PairingTarget) {
    if (quitRequested() || updates.installing()) return;
    capabilities.set(null);
    workspace.resetConnectionFeedback();
    if (initial) workspace.changeConnectionKind(initial.transport === "bluetooth" ? "bluetooth" : "wifi");
    initialPairing.set(initial ?? null);
    adding.set(true);
    void refreshCapabilities();
  }

  function closeAdd() {
    adding.set(false);
    initialPairing.set(null);
    void refreshCapabilities();
  }

  function chooseForget(id: string, name: string) {
    const reopenDevices = adding();
    if (reopenDevices) closeAdd();
    forgetError.set("");
    forget.set({ id, name, reopenDevices });
  }

  function closeForget(reopenDevices: boolean) {
    forget.set(null);
    if (reopenDevices) openAdd();
  }

  async function confirmForget() {
    const target = forget();
    if (!target || forgetting()) return;
    forgetting.set(true);
    forgetError.set("");
    try {
      await workspace.forgetTrustedDevice(target.id);
      closeForget(target.reopenDevices);
    } catch (error) {
      logError("device.forget.failed", error);
      forgetError.set(userFacingErrorText(locale(), error, "deviceForget"));
    } finally {
      forgetting.set(false);
    }
  }

  function toggleSidebar() {
    if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(150, "easeInEaseOut", "opacity"));
    workspace.toggleSidebar();
  }

  function registerExport(item: DeviceExport) {
    exports.update(value => [...value, item]);
    return () => exports.update(value => value.filter(entry => entry !== item));
  }

  function close() {
    // 等启动清理和日志初始化完成，再保存诊断并恢复配网前的网络。
    shutdown ??= ready.then(() => flushRuntimeLogs()).catch(error => logError("diagnostics.flush.failed", error))
      .then(() => client.shutdown()).catch(error => logError("shutdown.failed", error));
    return shutdown;
  }

  function quit() {
    if (updates.installing()) {
      Application.cancelQuitRequest();
      return;
    }
    if (quitRequested()) return;
    quitRequested.set(true);
    void close().then(() => Application.quit());
  }
  // 截获主窗关闭、原生退出菜单和系统退出，避免网络恢复受默认退出回调的时限约束。
  cleanup(win.on("closePress", quit));
  cleanup(Application.on("quitRequest", quit));
  if (mac) Application.setQuitRequestOptions({ system: true });
  cleanup(Application.on("quit", close));
  function showOverview() { workspace.activePage.set("overview"); }
  function showSettings() {
    if (!mac) {
      workspace.activePage.set("settings");
      return;
    }
    const existing = Window.get("settings");
    if (existing) {
      existing.show();
      existing.focus();
    } else {
      macSettingsOpen.set(true);
    }
  }
  function openHelp(topic: HelpTopicId) {
    const existing = Window.get("help");
    existing?.show();
    existing?.focus();
    help.set(topic);
    helpRequest.update(value => value + 1);
  }
  const shortcutsBlocked = () => adding() || forget() !== null || aboutOpen() || updates.dialog();
  const runWithoutDialog = (action: () => void) => () => {
    if (!shortcutsBlocked()) action();
  };
  if (!mac) cleanup(keymap.bind("mod+b", runWithoutDialog(toggleSidebar)));

  effect(() => {
    const copy = helpContent[locale()];
    Menu.setApplicationMenu([
      { label: t("app.shortName"), submenu: [
        mac
          ? { role: "about" }
          : { label: t("toolbar.about"), onSelect: runWithoutDialog(() => aboutOpen.set(true)) },
        { label: t("toolbar.checkUpdates"), onSelect: runWithoutDialog(() => void updates.check(true)) },
        { label: t("settings.title"), shortcut: "mod+,", onSelect: runWithoutDialog(showSettings) },
        { type: "separator" },
        mac && { role: "hide" },
        mac && { role: "hideOthers" },
        mac && { role: "showAll" },
        mac && { type: "separator" },
        { role: "quit", label: t("menu.quit"), shortcut: "mod+q", disabled: updates.installing() },
      ] },
      { label: t("menu.edit"), submenu: [
        { role: "undo" }, { role: "redo" }, { type: "separator" },
        { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
      ] },
      { label: t("menu.view"), submenu: [
        { label: t(workspace.sidebarCollapsed() ? "device.expandSidebar" : "device.collapseSidebar"),
          shortcut: mac ? "mod+b" : undefined,
          onSelect: runWithoutDialog(toggleSidebar) },
        { role: "toggleFullScreen" },
      ] },
      { label: t("menu.window"), submenu: [
        { role: "minimize" }, { role: "zoom" }, { role: "close" },
      ] },
      { label: t("menu.help"), submenu: [
        ...(["start", "troubleshooting", "support"] as const).map(topic => ({
          label: topic === "start" ? copy.title : copy.topics[topic].title,
          onSelect: () => openHelp(topic),
        })),
      ] },
    ]);
  });

  const collapsed = workspace.sidebarCollapsed;
  const alarmCount = computed(() => workspace.visibleSessions().reduce((count, session) => count + session.summary.alarmCount, 0));
  const alarmHistoryCounts = computed(() => alarms.history().reduce((counts, entry) => {
    if (alarmSource() && entry.sourceId !== alarmSource()) return counts;
    if (entry.alarm.level === "ERROR") counts.error++;
    else counts.warning++;
    return counts;
  }, { error: 0, warning: 0 }));
  const historyLabel = () => {
    const counts = alarmHistoryCounts();
    return counts.warning + counts.error > 0 ? t("realtime.showAlarmInfo", counts) : null;
  };
  const hasExports = () => exports().some(item => item.controller.export.phase() !== null || item.controller.export.error() !== null);

  return <View class="flex-1">
    <DesktopShell collapsed={collapsed()} overviewActive={workspace.activePage() === "overview"}
      settingsActive={workspace.activePage() === "settings"} hasOnline={online() > 0} hasAlarms={alarmCount() > 0}
      appName={t("app.shortName")}
      toggleLabel={`${t(collapsed() ? "device.expandSidebar" : "device.collapseSidebar")} (${keymap.label("mod+b")})`}
      onlineLabel={t("status.deviceOnline", { count: online() })}
      alarmsLabel={t("status.activeAlarms", { count: alarmCount() })}
      historyLabel={historyLabel()} historyOpen={alarms.open()}
      skipLabel={t("app.skipToMain")} sessionNotice={workspace.sessionNotice()}
      renderHistoryPanel={showDeviceName => <AlarmHistory state={alarms} preferences={preferences} sourceId={alarmSource()}
        showDeviceName={showDeviceName} />}
      warningLabel={`${t("realtime.warning")} ${alarmHistoryCounts().warning}`} faultLabel={`${t("realtime.faultLabel")} ${alarmHistoryCounts().error}`}
      navigationLabel={t("device.switcher")} overviewLabel={t("nav.connectShort")}
      settingsLabel={t("settings.title")} resizeLabel={t("device.resizeSidebar")}
      logo={logo} toggleIcon={appIconAsset("sidebar")}
      overviewIcon={appIconAsset("devices")} settingsIcon={appIconAsset("settings")}
      onToggleSidebar={toggleSidebar} onOverview={showOverview} onSettings={showSettings}
      onAlarmHistoryOpen={({ open }) => alarms.open.set(open)}
      deviceItems={
        <Each of={workspace.visibleSessions()} key={session => session.profile.sessionId}>{session =>
          <SidebarDevice name={session().profile.alias}
            status={session().connectionState === "connected" && session().profile.transport !== "serial"
              ? `${t("status.connected")} · ${t(`device.state.${session().summary.runState}`)}`
              : t(`status.${session().connectionState}`)}
            tone={session().summary.runState === "fault" ? "destructive" : session().connectionState === "connected" ? "success" : "muted"}
            alarms={session().summary.alarmCount > 0 ? t("status.activeAlarms", { count: session().summary.alarmCount }) : null}
            icon={appIconAsset(deviceIcon(session().profile.profileId))} collapsed={collapsed()}
            selected={workspace.activePage() === "device" && workspace.activeSessionId() === session().profile.sessionId}
            onOpen={() => workspace.openSession(session().profile.sessionId)} />}
        </Each>
      }>
      <If when={workspace.activePage() === "overview"}>
        <Scroll class="flex-1" contentClass="p-5">
          <Overview workspace={workspace} preferences={preferences} capabilities={capabilities()}
            openAdd={openAdd} onHelp={openHelp} forget={chooseForget} busy={adding() || updates.installing() || quitRequested()} notices={
              <If when={alarms.active().length > 0}>
                <AlarmNotices state={alarms} preferences={preferences} showDeviceName />
              </If>
            } />
        </Scroll>
      </If>
      <If when={workspace.activePage() === "settings"}>
        <Scroll class="flex-1" contentClass="p-5">
          <Settings preferences={preferences} updates={updates} onHelp={openHelp} />
        </Scroll>
      </If>
      <Each of={workspace.sessions()} key={session => session.profile.sessionId}>{session => (
        <DeviceScreen session={session()} workspace={workspace} preferences={preferences} checkpoints={checkpoints}
          registerExport={registerExport} onHeaderBottom={deviceHeaderBottom.set} />
      )}</Each>
    </DesktopShell>

    <If when={workspace.activePage() !== "overview" && alarms.active().length > 0}>
      {/* 设备页的提示放在设备头部下方，不遮挡页签和断开按钮。77 是工作区顶边加滚动内容的内边距。 */}
      <Overlay class="right-5 w-[352px]" style={{ pointerEvents: "box-none",
        top: workspace.activePage() === "device" && deviceHeaderBottom() > 0 ? 77 + deviceHeaderBottom() + 8 : 61 }}>
        <AlarmNotices state={alarms} preferences={preferences} showDeviceName={false} />
      </Overlay>
    </If>

    <If when={hasExports()}>
      {/* 保留底部倒序堆叠。报警历史可用时给右下胶囊与 400px 历史面板留出位置。 */}
      <Overlay class="bottom-5" style={{ right: historyLabel() ? 430 : 20 }}>
        <Scroll style={{ maxHeight: Math.max(0, (win.state()?.contentBounds.size.height ?? 900) - 40) }}
          contentClass="flex-col-reverse items-end gap-2">
          <Each of={exports()} key={item => item.id}>{item =>
            <ExportStatus controller={item().controller} preferences={preferences}
              name={item().session().profile.alias} connected={item().session().connectionState === "connected"} />}
          </Each>
        </Scroll>
      </Overlay>
    </If>

    <If when={adding() && !quitRequested()}>
      <ConnectionFlow workspace={workspace} preferences={preferences} capabilities={capabilities()}
        initial={initialPairing()} onClose={closeAdd} forget={chooseForget} />
    </If>
    <If when={forget()}>{target => (
      <Dialog open accessibilityLabel={t("device.forgetTitle")}
        class={`m-auto max-h-[90%] max-w-[95%] shrink-1 rounded-(--radius-dialog) border border-border ${compactDialogSurfaceClass ?? "bg-surface"} p-6`}
        style={{ ...floatingSurfaceStyle, width: 448 }} backdropClass={compactDialogBackdropClass} animation={reduceMotion() ? "none" : "fade"}
        closeOnEscape={!forgetting()} closeOnBackdropPress={!forgetting()}
        onOpenChange={({ open }) => { if (!open) closeForget(target().reopenDevices); }}>
        <View class="size-12 items-center justify-center rounded-2xl bg-destructive/10">
          <AppIcon name="trash" size={24} tone="destructive" />
        </View>
        <Text class="mt-4 text-xl font-semibold text-foreground" role="header">{t("device.forgetTitle")}</Text>
        <Text class="mt-2 text-sm font-semibold text-foreground">{target().name}</Text>
        <Text class={`mt-2 text-sm leading-6 ${compactDialogTextClass}`}>{t("device.forgetDescription")}</Text>
        <If when={forgetError()}>{message => (
          <View class="mt-4"><Notice message={message()} tone="destructive" /></View>
        )}</If>
        <View class="mt-4 flex-row justify-end gap-2">
          <Action label={t("connection.cancel")} variant="quiet" disabled={forgetting()} onPress={() => closeForget(target().reopenDevices)} />
          <Action label={t(forgetting() ? "device.forgetting" : "device.forgetConfirm")} variant="danger" busy={forgetting()}
            onPress={() => void confirmForget()} />
        </View>
      </Dialog>
    )}</If>
    <If when={!macSettingsOpen()}><UpdateDialog updates={updates} preferences={preferences} /></If>
    {mac && <Window id="settings" open={macSettingsOpen()} title={t("settings.title")}
      defaultSize={{ width: 680, height: 640 }} minSize={{ width: 540, height: 440 }} defaultPosition="center"
      minimizable={false} maximizable={false} backdrop="window"
      onOpenChange={event => macSettingsOpen.set(event.open)}>
      <View class="flex-1">
        <Scroll class="flex-1" contentClass="p-5">
          <Settings preferences={preferences} updates={updates} onHelp={openHelp} windowContent />
        </Scroll>
        <UpdateDialog updates={updates} preferences={preferences} />
      </View>
    </Window>}
    <About open={aboutOpen()} onClose={() => aboutOpen.set(false)} preferences={preferences} />
    <HelpWindow topic={help()} setTopic={help.set} openRequest={helpRequest()} preferences={preferences} />
  </View>;
}
