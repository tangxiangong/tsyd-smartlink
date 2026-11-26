import {
  LayoutAnimation, Scroll, Share, Text, View, cleanup, computed, effect, reduceMotion, safeArea, signal, untracked,
} from "nsh";
import { AlertDialog, NavPage, NavStack, createNavStack } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { createAlarms, AlarmHistory, AlarmNotices } from "../alarms";
import { createCheckpoints } from "../checkpoints";
import type { ConnectionFlowModel, PairingTarget } from "../connection";
import { DeviceScreen, createDeviceLogs, type DeviceExport, type DeviceLogs } from "../device";
import { identifyDevice } from "../lib/device-identification";
import { setPhoneHost } from "../lib/i18n";
import type { DeviceSession } from "../lib/device-kernel";
import type { HelpTopicId } from "../lib/help-content";
import { probeHostLinkCapabilities, type HostLinkCapabilities } from "../lib/host-capabilities";
import { logError, logRuntime } from "../lib/runtime-log";
import { userFacingErrorText } from "../lib/user-facing-error";
import type { LogController } from "../log-controller";
import { ExportStatus } from "../logs";
import { deviceIcons } from "../overview";
import { createPreferences } from "../preferences";
import { createRuntime } from "../runtime";
import { About, createUpdates, UpdateDialog } from "../settings";
import { Action, BottomSheet, Notice, Tap } from "../ui/controls";
import { AppIcon } from "../ui/AppIcon";
import { MOTION_SLOW_MS } from "../ui/motion";
import {
  continuousCornerStyle,
  iosChromeBackdrop,
  iosFloatingChromeClass,
  iosFloatingChromeStyle,
  iosPopoverBackdrop,
  isIos,
} from "../ui/appearance";
import { createWorkspace } from "../workspace";
import { MobileHelp, MobileSettings, pageHeader } from "./settings";
import { MobileAddPage, MobilePairPage } from "./connect";
import { MobileOverview } from "./overview";

type Route = { page: "home" } | { page: "settings" } | { page: "help"; topic: HelpTopicId } | { page: "add" } | { page: "pair" }
  | { page: "device"; sessionId: string };

// 添加设备与配对各只有一页；固定的路由值让外壳能按值找到并移除它们。
const addRoute: Route = { page: "add" };
const pairRoute: Route = { page: "pair" };

const ios = isIos;
const railHeight = 56;
/** iOS 把设备页压入原生导航栈（系统返回按钮、侧滑返回、液态玻璃导航栏）；Android 保持首页内切换与系统返回键。 */
const pushDevice = ios;

/** 手机外壳：首页在总览与设备工作区之间切换，底部设备栏切换设备；设置与帮助压入导航栈。 */
export function SmartLinkMobile() {
  setPhoneHost(true);
  const preferences = createPreferences();
  const { t, locale } = preferences;
  const { client, initialized } = createRuntime();
  const checkpoints = createCheckpoints();
  const ready = Promise.allSettled([initialized, checkpoints.initialize(), preferences.initialize()])
    .then(results => {
      for (const result of results) {
        if (result.status === "rejected") logError("startup.failed", result.reason);
      }
      logRuntime("started", { language: locale(), platformView: client.platformView() });
    });
  const workspace = createWorkspace(locale, checkpoints, ready);
  const alarmSource = () => workspace.activePage() === "device" ? workspace.activeSessionId() : null;
  const alarms = createAlarms(workspace.allAlarmSources, preferences, workspace.activePage, alarmSource);
  const nav = createNavStack<Route>([{ page: "home" }]);
  const adding = signal(false);
  const initialPairing = signal<PairingTarget | null>(null);
  const capabilities = signal<HostLinkCapabilities | null>(null);
  const flow = signal<ConnectionFlowModel | null>(null);
  const exports = signal<DeviceExport[]>([]);
  // 日志与导出控制器按会话持有，设备页压入、弹出或侧滑返回时不随页面卸载，也不重复登记。
  const deviceLogs = signal<ReadonlyMap<string, DeviceLogs>>(new Map());
  const deviceList = signal(false);
  const historyOpen = alarms.open;
  const aboutOpen = signal(false);
  const updates = createUpdates(preferences,
    () => workspace.sessions().filter(session => session.connectionState === "connected").length,
    () => false,
    () => adding() || workspace.isConnecting() || workspace.disconnectingSessionId() !== null);
  const shareError = signal("");
  let capabilityRequest = 0;
  let shareErrorTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(shareErrorTimer));
  function reportShareFailure() {
    clearTimeout(shareErrorTimer);
    shareError.set(t("logs.shareFailed"));
    shareErrorTimer = setTimeout(() => shareError.set(""), 4000);
  }

  void ready.then(() => { if (capabilityRequest === 0) return refreshCapabilities(); });
  async function refreshCapabilities() {
    const request = ++capabilityRequest;
    const result = await probeHostLinkCapabilities();
    if (request === capabilityRequest) capabilities.set(result);
  }

  function openAdd(initial?: PairingTarget) {
    if (adding()) return;
    capabilities.set(null);
    workspace.resetConnectionFeedback();
    if (initial) workspace.changeConnectionKind(initial.transport === "bluetooth" ? "bluetooth" : "wifi");
    else if (workspace.selectedKind() === "serial") workspace.changeConnectionKind("wifi");
    initialPairing.set(initial ?? null);
    adding.set(true);
    nav.push(addRoute);
    void refreshCapabilities();
  }
  /** 添加页离开导航栈（返回、连接成功）后，恢复首页的能力探测。 */
  function addPageClosed() {
    adding.set(false);
    initialPairing.set(null);
    void refreshCapabilities();
  }
  function showPairing(open: boolean) {
    if (open) nav.push(pairRoute);
    else if (nav.routes().includes(pairRoute)) nav.remove(pairRoute);
  }
  /** 忘记设备是破坏性操作，用系统确认框（UIAlertController / Material 对话框）。 */
  async function chooseForget(id: string, name: string) {
    const { action } = await AlertDialog.show({
      title: t("device.forgetTitle"),
      description: `${name}\n${t("device.forgetDescription")}`,
      actions: [
        { id: "cancel", label: t("connection.cancel"), role: "cancel" },
        { id: "forget", label: t("device.forgetConfirm"), role: "destructive" },
      ],
    });
    if (action !== "forget") return;
    try {
      await workspace.forgetTrustedDevice(id);
    } catch (error) {
      logError("device.forget.failed", error);
      await AlertDialog.show({
        title: t("device.forgetFailed"),
        description: userFacingErrorText(locale(), error, "deviceForget"),
        actions: [{ id: "close", label: t("connection.close"), role: "cancel" }],
      });
    }
  }
  function registerExport(item: DeviceExport) {
    exports.update(value => [...value, item]);
    return () => exports.update(value => value.filter(entry => entry !== item));
  }
  function animateSwitch() {
    if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(MOTION_SLOW_MS, "easeInEaseOut", "opacity"));
  }
  function showOverview() {
    if (!pushDevice) animateSwitch();
    deviceList.set(false);
    workspace.activePage.set("overview");
  }
  function openDevice(sessionId: string) {
    if (!pushDevice) animateSwitch();
    deviceList.set(false);
    workspace.openSession(sessionId);
  }
  /**
   * iOS：让导航栈跟随工作区的当前页面。只在工作区变化时同步（不追踪路由），
   * 用户侧滑或返回弹出设备页时由 `onDismiss` 把工作区切回总览，避免两边互相再压入。
   */
  function syncDeviceRoute() {
    if (!pushDevice) return;
    const routes = untracked(nav.routes);
    const top = routes[routes.length - 1];
    const sessionId = untracked(workspace.activeSessionId);
    if (untracked(workspace.activePage) !== "device" || !sessionId) {
      if (top?.page === "device") nav.popToRoot();
      return;
    }
    const route: Route = { page: "device", sessionId };
    if (top?.page === "home") nav.push(route);
    else if (top?.page === "device" && top.sessionId !== sessionId) nav.replace(route);
    // 添加设备或配对页仍在栈顶时不打断；它们关闭回到首页后再同步。
  }
  effect(() => {
    workspace.activePage();
    workspace.activeSessionId();
    syncDeviceRoute();
  });
  function openHelp(topic: HelpTopicId) { nav.push({ page: "help", topic }); }

  cleanup(BackHandler.on("press", () => {
    if (nav.routes().length === 1 && workspace.activePage() !== "overview") {
      showOverview();
      return true;
    }
    return false;
  }));

  const hasSessions = () => workspace.visibleSessions().length > 0;
  const bottomInset = () => (hasSessions() ? railHeight + 16 : 0) + safeArea().bottom + 16;
  const historyCounts = computed(() => alarms.history().reduce((counts, entry) => {
    if (alarmSource() && entry.sourceId !== alarmSource()) return counts;
    if (entry.alarm.level === "ERROR") counts.error++;
    else counts.warning++;
    return counts;
  }, { error: 0, warning: 0 }));
  const hasHistory = () => historyCounts().warning + historyCounts().error > 0;
  const hasExports = () => exports().some(item => item.controller.export.phase() !== null || item.controller.export.error() !== null);
  const activeSession = () => workspace.visibleSessions().find(session => session.profile.sessionId === workspace.activeSessionId()) ?? null;

  /** 设备栏、导出进度与报警历史胶囊：首页与（iOS）设备页各放一份，分享面板只在外壳里触发一次。 */
  function FloatingChrome(props: { overview: boolean }) {
    return <>
      <View class="absolute inset-x-4 items-end gap-2" style={{ bottom: bottomInset() - 8, pointerEvents: "box-none" }}>
        <If when={shareError()}>{message => <View class="w-full"><Notice message={message()} tone="destructive" /></View>}</If>
        <If when={hasExports()}>
          <View class="w-full gap-2" style={{ pointerEvents: "box-none" }}>
            <Each of={exports()} key={item => item.id}>{item =>
              <ExportStatus controller={item().controller} preferences={preferences}
                name={item().session().profile.alias} connected={item().session().connectionState === "connected"} />}
            </Each>
          </View>
        </If>
        <If when={hasHistory()}>
          <View class={`overflow-hidden rounded-full ${iosFloatingChromeClass}`} style={iosFloatingChromeStyle} ios={iosPopoverBackdrop}>
            <Tap class={`${ios ? "min-h-11" : "min-h-12"} flex-row items-center gap-2 rounded-full px-4 `}
              accessibilityLabel={t("realtime.showAlarmInfo", historyCounts())} onPress={() => historyOpen.set(true)}>
              <AppIcon name="alert-triangle" size={16} tone={historyCounts().error > 0 ? "destructive" : "warning"} />
              <Text class="text-sm font-semibold tabular-nums text-warning">{`${t("realtime.warning")} ${historyCounts().warning}`}</Text>
              <Text class="text-sm font-semibold tabular-nums text-destructive">{`${t("realtime.faultLabel")} ${historyCounts().error}`}</Text>
            </Tap>
          </View>
        </If>
      </View>
      <If when={hasSessions()}>
        <DeviceRail sessions={workspace.visibleSessions()} active={activeSession()}
          overview={props.overview} t={t} locale={locale()}
          onOverview={showOverview} onList={() => deviceList.set(true)} />
      </If>
    </>;
  }

  function DeviceContent(props: { session: DeviceSession }) {
    const id = props.session.profile.sessionId;
    return <If when={deviceLogs().get(id)}>{logs =>
      <DeviceScreen session={props.session} workspace={workspace} preferences={preferences} checkpoints={checkpoints}
        logs={logs()} bottomInset={bottomInset()} alarmNotice={
          <If when={alarmSource() === id && alarms.active().length > 0}>
            <View class="px-4 pb-3">
              <AlarmNotices state={alarms} preferences={preferences} showDeviceName={false} />
            </View>
          </If>
        } />
    }</If>;
  }

  /** 每个会话一个、不渲染任何内容：持有日志控制器并登记导出，寿命与会话一致。 */
  function SessionLogs(props: { session: () => DeviceSession }) {
    const id = untracked(props.session).profile.sessionId;
    const logs = createDeviceLogs(props.session, checkpoints, locale);
    deviceLogs.update(map => new Map(map).set(id, logs));
    cleanup(registerExport({ id, controller: logs.controller, session: props.session }));
    cleanup(() => deviceLogs.update(map => {
      const next = new Map(map);
      next.delete(id);
      return next;
    }));
    return null;
  }

  /** iOS 压入导航栈的设备页：系统导航栏标题为设备别名，返回按钮与侧滑返回由系统提供。 */
  function DevicePage(props: { sessionId: string }) {
    const session = () => workspace.sessions().find(item => item.profile.sessionId === props.sessionId) ?? null;
    return <NavPage title={session()?.profile.alias ?? t("mobile.deviceTitle")} headerBackTitle={t("nav.connectShort")}
      class="flex-1 bg-background" headerClass={pageHeader}
      onDismiss={() => {
        if (untracked(workspace.activeSessionId) === props.sessionId && untracked(workspace.activePage) === "device") {
          workspace.activePage.set("overview");
        }
      }}>
      <View class="flex-1">
        <If when={session()}>{current => <DeviceContent session={current()} />}</If>
        <FloatingChrome overview={false} />
      </View>
    </NavPage>;
  }

  function Home() {
    // iOS 设备页另行压入，首页始终是总览；Android 仍在首页内切换总览与设备工作区。
    const overviewShown = () => pushDevice || workspace.activePage() !== "device";
    return <NavPage title={t("nav.connectShort")} headerVisible={ios} headerLargeTitle={ios} headerClass={pageHeader}
      ios={{
        headerRightItems: [
          { key: "add", systemItem: "add", label: t("overview.add"), disabled: adding() || workspace.isConnecting(), onPress: () => openAdd() },
          { key: "settings", symbol: "gearshape", label: t("settings.title"), onPress: () => nav.push({ page: "settings" }) },
        ],
      }}
      class="flex-1 bg-background">
      <View class="flex-1" style={{ paddingTop: ios ? 0 : safeArea().top }}>
        <If when={!overviewShown()}>
          <View class="min-h-12 flex-row items-center gap-1 px-1">
            <Tap class="h-12 flex-row items-center gap-0.5 rounded-(--radius) px-2 "
              accessibilityLabel={t("mobile.back")} onPress={showOverview}>
              <View class="rotate-180"><AppIcon name="arrow" size={22} /></View>
            </Tap>
            <Text class="text-xl font-medium text-foreground" role="header" style={{ numberOfLines: 1 }}>{t("mobile.deviceTitle")}</Text>
          </View>
        </If>
        <If when={overviewShown()}>
          <Scroll class="flex-1" contentClass="px-4 pt-2" contentStyle={{ paddingBottom: bottomInset() }}>
            <MobileOverview workspace={workspace} preferences={preferences} capabilities={capabilities()}
              openAdd={openAdd} forget={(id, name) => void chooseForget(id, name)} busy={adding()} headerInBar={ios}
              onSettings={() => nav.push({ page: "settings" })} onGuide={() => openHelp("start")} />
          </Scroll>
        </If>
        <If when={!pushDevice}>
          <Each of={workspace.sessions()} key={session => session.profile.sessionId}>{session => (
            <DeviceContent session={session()} />
          )}</Each>
        </If>

        <If when={overviewShown() && alarms.active().length > 0}>
          <View class="absolute inset-x-4" style={{ top: safeArea().top + (ios ? 8 : 64), pointerEvents: "box-none" }}>
            <AlarmNotices state={alarms} preferences={preferences} showDeviceName />
          </View>
        </If>
        <FloatingChrome overview={pushDevice || workspace.activePage() !== "device"} />
      </View>
    </NavPage>;
  }

  return <View class="flex-1 bg-background">
    <Each of={workspace.sessions()} key={session => session.profile.sessionId}>{session => <SessionLogs session={session} />}</Each>
    <Each of={exports()} key={item => item.id}>{item =>
      <ShareFinishedExport controller={item().controller} title={item().session().profile.alias} onFailure={reportShareFailure} />}
    </Each>
    <NavStack state={nav} class="flex-1">{route => {
      if (route.page === "device") return <DevicePage sessionId={route.sessionId} />;
      if (route.page === "settings") {
        return <NavPage title={t("settings.title")} class="flex-1 bg-background" headerClass={pageHeader}>
          <Scroll class="flex-1" contentClass="px-4 pt-4" contentStyle={{ paddingBottom: safeArea().bottom + 24 }}>
            <MobileSettings onCheckUpdates={() => void updates.check(true)} preferences={preferences} initialized={initialized}
              version={updates.version} onHelp={openHelp} onAbout={() => aboutOpen.set(true)} />
          </Scroll>
        </NavPage>;
      }
      if (route.page === "help") return <MobileHelp topic={route.topic} preferences={preferences} onTopic={openHelp} />;
      if (route.page === "add") {
        return <MobileAddPage workspace={workspace} preferences={preferences} capabilities={capabilities()}
          initial={initialPairing()} onClose={() => { nav.popToRoot(); syncDeviceRoute(); }} forget={(id, name) => void chooseForget(id, name)}
          onFlow={value => { flow.set(value); if (!value) addPageClosed(); }} onPairingChange={showPairing} />;
      }
      if (route.page === "pair") {
        const current = untracked(flow);
        return current ? <MobilePairPage flow={current} /> : <NavPage class="flex-1 bg-background" headerClass={pageHeader} />;
      }
      return <Home />;
    }}</NavStack>

    {/* 底部面板走 ui 层：iOS 为系统 pageSheet（分档高度、系统抓手、下滑关闭），Android 为 Material 底部面板。 */}
    <BottomSheet open={deviceList()} title={t("mobile.deviceList")}
      subtitle={t("mobile.deviceCount", { count: workspace.visibleSessions().length })}
      onClose={() => deviceList.set(false)}
      actions={<Action label={t("connection.close")} icon="close" iconOnly variant="quiet" onPress={() => deviceList.set(false)} />}>
      <Scroll class="shrink">
        <Each of={workspace.visibleSessions()} key={session => session.profile.sessionId}>{(session, index) =>
          <DeviceListRow session={session()} index={index()} t={t} locale={locale()}
            selected={workspace.activePage() === "device" && workspace.activeSessionId() === session().profile.sessionId}
            onPress={() => openDevice(session().profile.sessionId)} />}
        </Each>
      </Scroll>
    </BottomSheet>

    <BottomSheet open={historyOpen()} title={t("realtime.connectionAlerts")} headerHidden fill flush
      onClose={() => historyOpen.set(false)}>
      <AlarmHistory state={alarms} preferences={preferences} sourceId={alarmSource()}
        showDeviceName={workspace.activePage() !== "device"} />
    </BottomSheet>

    <UpdateDialog updates={updates} preferences={preferences} />
    <About open={aboutOpen()} onClose={() => aboutOpen.set(false)} preferences={preferences} version={updates.version} />
  </View>;
}

/** 手机端导出写入应用目录；完成后立即打开系统分享面板，由用户保存或发送文件。 */
function ShareFinishedExport(props: { controller: LogController; title: string; onFailure: () => void }) {
  let shared = "";
  effect(() => {
    const state = props.controller.export;
    const path = state.path();
    if (state.phase() !== "finished" || !path || path === shared) return;
    shared = path;
    Share.show({ title: props.title, files: [path] }).catch(error => {
      logError("export.share.failed", error);
      props.onFailure();
    });
  });
  return null;
}

function DeviceRail(props: {
  sessions: DeviceSession[]; active: DeviceSession | null; overview: boolean; t: ReturnType<typeof createPreferences>["t"]; locale: string;
  onOverview: () => void; onList: () => void;
}) {
  const shown = () => props.active ?? props.sessions[0] ?? null;
  const type = () => {
    const session = shown();
    return session ? identifyDevice(session.profile.advertisedName, props.locale as never, session.profile.profileId).type : "unknown";
  };
  return <View class={`absolute flex-row items-center gap-2 px-2 ${ios
      ? `inset-x-4 overflow-hidden rounded-full ${iosFloatingChromeClass}`
      : "inset-x-0 border-t border-border bg-surface"}`}
    ios={iosChromeBackdrop}
    style={{
      ...(ios ? iosFloatingChromeStyle : undefined),
      bottom: ios ? safeArea().bottom + 8 : 0,
      height: ios ? 56 : 64 + safeArea().bottom,
      paddingBottom: ios ? 0 : safeArea().bottom,
    }}
    role="toolbar" accessibilityLabel={props.t("device.switcher")}>
    <Tap class={`${ios ? "size-11 rounded-full" : "h-10 w-14 rounded-full"} items-center justify-center ${props.overview ? "bg-primary/15" : ""}`}
      accessibilityLabel={props.t("nav.connectShort")} selected={props.overview} onPress={props.onOverview}>
      <AppIcon name="devices" size={22} tone={props.overview ? "primary" : "muted"} />
    </Tap>
    <View class="h-6 w-px bg-border" />
    <Tap class={`min-w-0 flex-1 flex-row items-center gap-2 px-3 ${ios ? "h-11 rounded-full" : "h-12 rounded-full"} ${props.overview ? "" : "bg-primary/15"}`}
      accessibilityLabel={`${props.t("mobile.deviceList")} · ${shown()?.profile.alias ?? ""}`} onPress={props.onList}>
      <AppIcon name={deviceIcons[type()]} size={20} tone={props.overview ? "muted" : "primary"} />
      <Text class={`min-w-0 flex-1 text-(length:--text-footnote) font-medium ${props.overview ? "text-foreground" : "text-primary"}`} style={{ numberOfLines: 1 }}>{shown()?.profile.alias ?? ""}</Text>
      <View class="rounded-full bg-muted px-2 py-0.5">
        <Text class="text-xs tabular-nums text-muted-foreground">{props.t("mobile.deviceCountShort", { count: props.sessions.length })}</Text>
      </View>
      <View class="rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
    </Tap>
  </View>;
}

function DeviceListRow(props: {
  session: DeviceSession; index: number; selected: boolean; t: ReturnType<typeof createPreferences>["t"]; locale: string; onPress: () => void;
}) {
  const profile = () => props.session.profile;
  const fault = () => props.session.summary.runState === "fault";
  const online = () => props.session.connectionState === "connected";
  const type = () => identifyDevice(profile().advertisedName, props.locale as never, profile().profileId).type;
  const status = () => fault() ? props.t("device.state.fault") : props.t(`status.${props.session.connectionState}`);
  return <Tap feedback="wash" class={`min-h-18 flex-row items-center gap-3 rounded-(--radius-card) px-2.5 py-2 ${props.selected ? "bg-muted" : ""}`}
    style={continuousCornerStyle}
    accessibilityLabel={`${profile().alias} · ${status()}`} selected={props.selected} onPress={props.onPress}>
    <View class="size-11 items-center justify-center rounded-(--radius-card) bg-primary/10" style={continuousCornerStyle}>
      <AppIcon name={deviceIcons[type()]} size={22} tone={fault() ? "destructive" : online() ? "primary" : "muted"} />
      <View class={`absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-surface ${fault() ? "bg-destructive" : online() ? "bg-success" : "bg-muted-foreground"}`} />
    </View>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-(length:--text-control) font-medium text-foreground" style={{ numberOfLines: 1 }}>{profile().alias}</Text>
      <Text class={`text-(length:--text-footnote) ${fault() ? "text-destructive" : "text-muted-foreground"}`}>{status()}</Text>
    </View>
    <If when={props.selected}><Text class="text-xs font-semibold text-primary">{props.t("mobile.currentDevice")}</Text></If>
  </Tap>;
}
