import {
  LayoutAnimation, Overlay, Scroll, Text, View, cleanup, computed, effect, keymap, platform, reduceMotion, signal,
} from "nsh";
import { Application, Menu, Window, currentWindow } from "nsh/desktop";
import { DesktopShell, SidebarDevice, SmartLink } from "tsyd-smartlink/native";
import logo from "../shared/assets/logo.png";
import { createAlarms, AlarmHistory, AlarmNotices } from "./alarms";
import { createCheckpoints } from "./checkpoints";
import { ConnectionFlow, type PairingTarget } from "./connection";
import { DeviceScreen, type DeviceExport } from "./device";
import { probeHostLinkCapabilities, type HostLinkCapabilities } from "./lib/host-capabilities";
import { logError, logRuntime } from "./lib/runtime-log";
import { userFacingErrorText } from "./lib/user-facing-error";
import { ExportStatus } from "./logs";
import { Overview } from "./overview";
import { createPreferences } from "./preferences";
import { createRuntime } from "./runtime";
import { createUpdates, Settings, HelpWindow, About, aboutAppName, aboutContactLines, UpdateDialog } from "./settings";
import { helpContent, type HelpTopicId } from "./lib/help-content";
import { continuousCornerStyle, windowsChromeFillClass, windowsMicaBackdrop } from "./ui/appearance";
import { Action, CompactDialog, Notice } from "./ui/controls";
import { AppIcon, appIconAsset, deviceIcon } from "./ui/AppIcon";
import { UiGalleryWindow } from "./ui/gallery";
import { MOTION_BASE_MS } from "./ui/motion";
import { createWorkspace } from "./workspace";

/** 与 Rust DesktopShell 一致的标题栏与工作区几何常量，浮层偏移均由此推导。 */
const DESKTOP_TITLEBAR_HEIGHT = { macos: 56, windows: 48, linux: 46 } as const;
const WORKSPACE_TOP_MARGIN = 4;
const WORKSPACE_CONTENT_INSET = 20;
const OVERLAY_EDGE_INSET = 20;
const OVERLAY_HEADER_GAP = 8;
const ALARM_NOTICE_WIDTH = 352;
const ALARM_HISTORY_PANEL_WIDTH = 400;
const ALARM_HISTORY_GAP = 10;

/** 负责窗口、全局导航及视图生命周期。设备服务和用户偏好各自拥有状态。 */
export function SmartLinkDesktop() {
  const preferences = createPreferences();
  const { t, locale } = preferences;
  const { client, initialized, shutdown } = createRuntime();
  const checkpoints = createCheckpoints();
  const ready = Promise.allSettled([
    initialized,
    checkpoints.initialize(),
    preferences.initialize(),
  ])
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
  /** 已登记且尚未确认断开的传输会话，包含仍待释放的异常连接。 */
  const heldConnections = computed(() => workspace.visibleSessions().length);
  const adding = signal(false);
  const quitRequested = signal(false);
  const confirmQuitOpen = signal(false);
  const updates = createUpdates(preferences, heldConnections, () => workspace.activePage() === "settings",
    () => quitRequested() || confirmQuitOpen() || adding() || workspace.isConnecting() || workspace.disconnectingSessionId() !== null);
  const initialPairing = signal<PairingTarget | null>(null);
  const aboutOpen = signal(false);
  const galleryOpen = signal(false);
  const help = signal<HelpTopicId | null>(null);
  const helpRequest = signal(0);
  const capabilities = signal<HostLinkCapabilities | null>(null);
  const forget = signal<{ id: string; name: string; reopenDevices: boolean } | null>(null);
  const forgetting = signal(false);
  const forgetError = signal("");
  const exports = signal<DeviceExport[]>([]);
  const deviceHeaderBottom = signal(0);
  let capabilityRequest = 0;
  let primaryMenuOpen = false;

  const win = currentWindow();
  const mac = platform.os === "macos";
  const windows = platform.os === "windows";
  const linux = platform.os === "linux";
  // 三大桌面端统一为单层整合标题栏：系统窗口控制键居中嵌入顶部工具栏。
  const toolbarHeight = mac ? DESKTOP_TITLEBAR_HEIGHT.macos : windows ? DESKTOP_TITLEBAR_HEIGHT.windows : DESKTOP_TITLEBAR_HEIGHT.linux;
  if (mac) {
    win.set({ titleBar: { style: "hidden", height: DESKTOP_TITLEBAR_HEIGHT.macos, controlsOffset: { x: 16, y: 22 } } });
  } else if (windows) {
    win.set({ titleBar: { style: "hidden", height: DESKTOP_TITLEBAR_HEIGHT.windows }, backdrop: windowsMicaBackdrop ?? "none" });
  } else if (linux) {
    win.set({ titleBar: { style: "hidden", height: DESKTOP_TITLEBAR_HEIGHT.linux } });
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
    if (quitRequested() || confirmQuitOpen() || updates.installing()) return;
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
    if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(MOTION_BASE_MS, "easeInEaseOut", "opacity"));
    workspace.toggleSidebar();
  }

  function registerExport(item: DeviceExport) {
    exports.update(value => [...value, item]);
    return () => exports.update(value => value.filter(entry => entry !== item));
  }

  function close() {
    // 等启动清理和日志初始化完成，再保存诊断并恢复配网前的网络。
    return ready.then(shutdown);
  }

  function confirmQuit() {
    if (quitRequested()) return;
    confirmQuitOpen.set(false);
    quitRequested.set(true);
    void close().then(() => Application.quit());
  }

  function cancelQuit() {
    confirmQuitOpen.set(false);
    Application.cancelQuitRequest();
  }

  function quit() {
    if (updates.installing()) {
      Application.cancelQuitRequest();
      return;
    }
    if (quitRequested()) return;
    // 有设备在线监护时先弹窗确认，防止误关闭中断实时监护。
    if (heldConnections() > 0) {
      confirmQuitOpen.set(true);
      return;
    }
    confirmQuit();
  }
  // 截获主窗关闭、原生退出菜单和系统退出，避免网络恢复受默认退出回调的时限约束。
  cleanup(win.on("closePress", quit));
  cleanup(Application.on("quitRequest", quit));
  if (mac) Application.setQuitRequestOptions({ system: true });
  cleanup(Application.on("quit", close));
  function showOverview() { workspace.activePage.set("overview"); }
  function showSettings() {
    workspace.activePage.set("settings");
    if (mac) win.focus();
  }
  function showAbout() {
    if (mac && SmartLink.showMacosAbout?.(aboutAppName(), updates.version, aboutContactLines(t).join("\n"))) return;
    aboutOpen.set(true);
  }
  function openHelp(topic: HelpTopicId) {
    const existing = Window.get("help");
    existing?.show();
    existing?.focus();
    help.set(topic);
    helpRequest.update(value => value + 1);
  }
  function openGallery() {
    const existing = Window.get("ui-gallery");
    existing?.show();
    existing?.focus();
    galleryOpen.set(true);
  }
  const shortcutsBlocked = () => adding() || forget() !== null || aboutOpen() || confirmQuitOpen() || updates.dialog();
  const runWithoutDialog = (action: () => void) => () => {
    if (!shortcutsBlocked()) action();
  };
  cleanup(keymap.bind("mod+shift+g", runWithoutDialog(() => {
    if (galleryOpen()) galleryOpen.set(false);
    else openGallery();
  })));

  if (mac) {
    // macOS 遵循 HIG 保留系统顶部菜单栏：⌘B 沿用原有习惯，⌃⌘S 为系统侧栏快捷键。
    // 系统项显式使用应用内语言的词条，切换语言后菜单与界面保持一致。
    cleanup(keymap.bind("ctrl+cmd+s", runWithoutDialog(toggleSidebar)));
    effect(() => {
      const copy = helpContent[locale()];
      const name = aboutAppName();
      const updateBusy = updates.version === "--" || updates.checking() || updates.downloading();
      Menu.setApplicationMenu([
        { label: t("app.shortName"), submenu: [
          { label: t("menu.about", { name }), onSelect: showAbout },
          { label: t("menu.checkUpdates"), disabled: updateBusy, onSelect: runWithoutDialog(() => void updates.check(true)) },
          { type: "separator" },
          { label: t("menu.settings"), shortcut: "mod+,", onSelect: runWithoutDialog(showSettings) },
          { type: "separator" },
          { role: "hide", label: t("menu.hide", { name }) },
          { role: "hideOthers", label: t("menu.hideOthers") },
          { role: "showAll", label: t("menu.showAll") },
          { type: "separator" },
          { role: "quit", label: t("menu.quitApp", { name }), disabled: updates.installing() },
        ] },
        { label: t("menu.edit"), submenu: [
          { role: "undo", label: t("menu.undo") }, { role: "redo", label: t("menu.redo") }, { type: "separator" },
          { role: "cut", label: t("menu.cut") }, { role: "copy", label: t("menu.copy") },
          { role: "paste", label: t("menu.paste") }, { role: "selectAll", label: t("menu.selectAll") },
        ] },
        { label: t("menu.view"), submenu: [
          { label: t(workspace.sidebarCollapsed() ? "menu.showSidebar" : "menu.hideSidebar"),
            shortcut: "mod+b",
            onSelect: runWithoutDialog(toggleSidebar) },
          { role: "toggleFullScreen", label: t("menu.toggleFullScreen") },
        ] },
        { label: t("menu.window"), submenu: [
          { role: "minimize", label: t("menu.minimize") }, { role: "zoom", label: t("menu.zoom") },
          { role: "close", label: t("menu.closeWindow") },
        ] },
        { label: t("menu.help"), submenu: [
          ...(["start", "troubleshooting", "support"] as const).map(topic => ({
            label: topic === "start" ? copy.title : copy.topics[topic].title,
            onSelect: () => openHelp(topic),
          })),
        ] },
      ]);
    });
  } else {
    // Windows 与 Linux 不套用 macOS 菜单栏，只保留标准桌面快捷键。
    // Ctrl+Q 与 Alt+F4 由平台保留（绑定会抛错），它们经 quitRequest / closePress 进入 quit() 的确认流程。
    cleanup(keymap.bind("mod+b", runWithoutDialog(toggleSidebar)));
    cleanup(keymap.bind("mod+,", runWithoutDialog(showSettings)));
    cleanup(keymap.bind("f1", runWithoutDialog(() => openHelp("start"))));
  }

  /** Windows / Linux 隐藏系统标题栏后没有菜单栏：工具栏末端的主菜单承载关于、检查更新、帮助与退出。 */
  async function openPrimaryMenu(at: { x: number; y: number }) {
    if (shortcutsBlocked() || primaryMenuOpen) return;
    const copy = helpContent[locale()];
    const updateBusy = updates.version === "--" || updates.checking() || updates.downloading();
    primaryMenuOpen = true;
    try {
      await Menu.popup([
        { label: t("settings.title"), shortcut: "mod+,", onSelect: showSettings },
        { label: t("menu.checkUpdates"), disabled: updateBusy, onSelect: () => void updates.check(true) },
        { type: "separator" },
        ...(["start", "troubleshooting", "support"] as const).map(topic => ({
          label: topic === "start" ? copy.title : copy.topics[topic].title,
          shortcut: topic === "start" ? "f1" : undefined,
          onSelect: () => openHelp(topic),
        })),
        { type: "separator" },
        { label: t("menu.aboutApp", { name: aboutAppName() }), onSelect: showAbout },
        { label: t("menu.quit"), disabled: updates.installing(), onSelect: quit },
      ], at);
    } catch (error) {
      logError("menu.open.failed", error);
    } finally {
      primaryMenuOpen = false;
    }
  }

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

  return <View class={`flex-1 ${windowsChromeFillClass(preferences.theme())}`}>
    <DesktopShell collapsed={collapsed()} overviewActive={workspace.activePage() === "overview"}
      settingsActive={workspace.activePage() === "settings"} hasOnline={online() > 0} hasAlarms={alarmCount() > 0}
      appName={t("app.shortName")}
      toggleLabel={`${t(collapsed() ? "device.expandSidebar" : "device.collapseSidebar")} (${keymap.label("mod+b")})`}
      onlineLabel={t("status.deviceOnline", { count: online() })}
      alarmsLabel={t("status.activeAlarms", { count: alarmCount() })}
      historyLabel={historyLabel()} historyOpen={alarms.open()}
      skipLabel={t("app.skipToMain")} sessionNotice={workspace.sessionNotice()}
      renderHistoryPanel={() => <AlarmHistory state={alarms} preferences={preferences} sourceId={alarmSource()}
        showDeviceName={workspace.activePage() === "overview"} />}
      warningLabel={`${t("realtime.warning")} ${alarmHistoryCounts().warning}`} faultLabel={`${t("realtime.faultLabel")} ${alarmHistoryCounts().error}`}
      navigationLabel={t("device.switcher")} overviewLabel={t("nav.connectShort")}
      settingsLabel={t("settings.title")} resizeLabel={t("device.resizeSidebar")}
      logo={logo} toggleIcon={appIconAsset("sidebar")}
      overviewIcon={appIconAsset("devices")} settingsIcon={appIconAsset("settings")}
      onToggleSidebar={toggleSidebar} onOverview={showOverview} onSettings={showSettings}
      onAlarmHistoryOpen={({ open }) => alarms.open.set(open)}
      menuLabel={mac ? null : t("menu.primary")} menuIcon={appIconAsset("menu")} onMenu={at => void openPrimaryMenu(at)}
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
          <Settings preferences={preferences} updates={updates} initialized={initialized} onHelp={openHelp}
            onOpenGallery={openGallery} />
        </Scroll>
      </If>
      <Each of={workspace.sessions()} key={session => session.profile.sessionId}>{session => (
        <DeviceScreen session={session()} workspace={workspace} preferences={preferences} checkpoints={checkpoints}
          registerExport={registerExport} onHeaderBottom={deviceHeaderBottom.set} />
      )}</Each>
    </DesktopShell>

    <If when={workspace.activePage() !== "overview" && alarms.active().length > 0}>
      {/* 设备页的提示放在设备头部下方，不遮挡页签和断开按钮；偏移由当前平台标题栏与工作区内边距推导。 */}
      <Overlay class="right-5" style={{
        width: ALARM_NOTICE_WIDTH,
        pointerEvents: "box-none",
        top: workspace.activePage() === "device" && deviceHeaderBottom() > 0
          ? toolbarHeight + WORKSPACE_TOP_MARGIN + WORKSPACE_CONTENT_INSET + deviceHeaderBottom() + OVERLAY_HEADER_GAP
          : toolbarHeight + WORKSPACE_TOP_MARGIN + 1,
      }}>
        <AlarmNotices state={alarms} preferences={preferences} showDeviceName={false} />
      </Overlay>
    </If>

    <If when={hasExports()}>
      {/* 保留底部倒序堆叠。报警历史可用时避让右下胶囊与历史面板。 */}
      <Overlay class="bottom-5" style={{
        right: historyLabel()
          ? OVERLAY_EDGE_INSET + ALARM_HISTORY_PANEL_WIDTH + ALARM_HISTORY_GAP
          : OVERLAY_EDGE_INSET,
      }}>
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
      <CompactDialog open role="alertdialog" width={420} locked={forgetting()}
        title={t("device.forgetTitle")} description={t("device.forgetDescription")}
        onClose={() => closeForget(target().reopenDevices)}>
        <View class="flex-row items-center gap-3 rounded-(--radius-card) border border-border bg-card/80 px-3 py-2.5" style={continuousCornerStyle}>
          <View class="size-9 shrink-0 items-center justify-center rounded-(--radius) bg-destructive/10" style={continuousCornerStyle}>
            <AppIcon name="trash" size={18} tone="destructive" />
          </View>
          <Text class="min-w-0 flex-1 text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>{target().name}</Text>
        </View>
        <If when={forgetError()}>{message => <Notice message={message()} tone="destructive" />}</If>
        <View class="flex-row justify-end gap-2">
          <Action label={t("connection.cancel")} variant="quiet" disabled={forgetting()} onPress={() => closeForget(target().reopenDevices)} />
          <Action label={t(forgetting() ? "device.forgetting" : "device.forgetConfirm")} variant="danger" busy={forgetting()}
            onPress={() => void confirmForget()} />
        </View>
      </CompactDialog>
    )}</If>
    <CompactDialog open={confirmQuitOpen()} role="alertdialog" width={400}
      title={t("quit.confirmTitle")}
      description={t("quit.confirmDescription", { count: heldConnections() })}
      onClose={cancelQuit}>
      <View class="flex-row justify-end gap-2">
        <Action label={t("connection.cancel")} variant="quiet" onPress={cancelQuit} />
        <Action label={t("quit.confirmAction")} variant="danger" onPress={confirmQuit} />
      </View>
    </CompactDialog>
    <UpdateDialog updates={updates} preferences={preferences} />
    <About open={aboutOpen()} onClose={() => aboutOpen.set(false)} preferences={preferences} version={updates.version} />
    <HelpWindow topic={help()} setTopic={help.set} openRequest={helpRequest()} preferences={preferences} />
    <UiGalleryWindow open={galleryOpen()} onClose={() => galleryOpen.set(false)} preferences={preferences} />
  </View>;
}
