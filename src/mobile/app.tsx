import {
  LayoutAnimation, Scroll, Share, Text, View, cleanup, computed, effect, platform, reduceMotion, safeArea, signal, untracked,
} from "nsh";
import { AlertDialog, Button, NavPage, NavStack, Sheet, createNavStack } from "nsh/base";
import { BackHandler } from "nsh/mobile";
import { createAlarms, AlarmHistory, AlarmNotices } from "../alarms";
import { createCheckpoints } from "../checkpoints";
import type { ConnectionFlowModel, PairingTarget } from "../connection";
import { DeviceScreen, type DeviceExport } from "../device";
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
import { About } from "../settings";
import { Action, Notice } from "../ui/controls";
import { AppIcon } from "../ui/AppIcon";
import { createWorkspace } from "../workspace";
import { MobileHelp, MobileSettings, pageHeader } from "./settings";
import { MobileAddPage, MobilePairPage } from "./connect";
import { MobileOverview } from "./overview";

type Route = { page: "home" } | { page: "settings" } | { page: "help"; topic: HelpTopicId } | { page: "add" } | { page: "pair" };

// 添加设备与配对各只有一页；固定的路由值让外壳能按值找到并移除它们。
const addRoute: Route = { page: "add" };
const pairRoute: Route = { page: "pair" };

const ios = platform.os === "ios";
const railHeight = 56;

/** 手机外壳：首页在总览与设备工作区之间切换，底部设备栏切换设备；设置与帮助压入导航栈。 */
export function SmartLinkMobile() {
  setPhoneHost(true);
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
  const nav = createNavStack<Route>([{ page: "home" }]);
  const adding = signal(false);
  const initialPairing = signal<PairingTarget | null>(null);
  const capabilities = signal<HostLinkCapabilities | null>(null);
  const flow = signal<ConnectionFlowModel | null>(null);
  const exports = signal<DeviceExport[]>([]);
  const deviceList = signal(false);
  const historyOpen = alarms.open;
  const aboutOpen = signal(false);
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
    if (!reduceMotion()) LayoutAnimation.configureNext(LayoutAnimation.create(200, "easeInEaseOut", "opacity"));
  }
  function showOverview() {
    animateSwitch();
    deviceList.set(false);
    workspace.activePage.set("overview");
  }
  function openDevice(sessionId: string) {
    animateSwitch();
    deviceList.set(false);
    workspace.openSession(sessionId);
  }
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

  function Home() {
    return <NavPage title={t("nav.connectShort")} headerVisible={false} class="flex-1 bg-background">
      <View class="flex-1" style={{ paddingTop: safeArea().top }}>
        <If when={workspace.activePage() === "device"}>
          <View class="min-h-12 flex-row items-center gap-1 px-1">
            <Button class={`${ios ? "h-11" : "h-12"} flex-row items-center gap-0.5 rounded-(--radius) border border-transparent px-2 active:opacity-60`}
              accessibilityLabel={t("mobile.back")} onPress={showOverview}>
              <If when={ios} else={<View class="rotate-180"><AppIcon name="arrow" size={22} /></View>}>
                <AppIcon name="chevron-left" size={20} tone="primary" />
                <Text class="text-[17px] text-primary">{t("nav.connectShort")}</Text>
              </If>
            </Button>
            <Text class={ios ? "absolute inset-x-24 text-center text-[17px] font-semibold text-foreground"
              : "text-xl font-medium text-foreground"} role="header" style={{ numberOfLines: 1 }}>{t("mobile.deviceTitle")}</Text>
          </View>
        </If>
        <If when={workspace.activePage() !== "device"}>
          <Scroll class="flex-1" contentClass="px-4 pt-2" contentStyle={{ paddingBottom: bottomInset() }}>
            <MobileOverview workspace={workspace} preferences={preferences} capabilities={capabilities()}
              openAdd={openAdd} forget={(id, name) => void chooseForget(id, name)} busy={adding()}
              onSettings={() => nav.push({ page: "settings" })} onGuide={() => openHelp("start")} />
          </Scroll>
        </If>
        <Each of={workspace.sessions()} key={session => session.profile.sessionId}>{session => (
          <DeviceScreen session={session()} workspace={workspace} preferences={preferences} checkpoints={checkpoints}
            registerExport={registerExport} bottomInset={bottomInset()} alarmNotice={
              <If when={alarmSource() === session().profile.sessionId && alarms.active().length > 0}>
                <View class="px-4 pb-3">
                  <AlarmNotices state={alarms} preferences={preferences} showDeviceName={false} />
                </View>
              </If>
            } />
        )}</Each>

        <If when={workspace.activePage() !== "device" && alarms.active().length > 0}>
          <View class="absolute inset-x-4" style={{ top: safeArea().top + 64, pointerEvents: "box-none" }}>
            <AlarmNotices state={alarms} preferences={preferences} showDeviceName />
          </View>
        </If>
        <View class="absolute inset-x-4 items-end gap-2" style={{ bottom: bottomInset() - 8, pointerEvents: "box-none" }}>
          <If when={shareError()}>{message => <View class="w-full"><Notice message={message()} tone="destructive" /></View>}</If>
          <Each of={exports()} key={item => item.id}>{item =>
            <ShareFinishedExport controller={item().controller} title={item().session().profile.alias} onFailure={reportShareFailure} />}
          </Each>
          <If when={hasExports()}>
            <View class="w-full gap-2" style={{ pointerEvents: "box-none" }}>
              <Each of={exports()} key={item => item.id}>{item =>
                <ExportStatus controller={item().controller} preferences={preferences}
                  name={item().session().profile.alias} connected={item().session().connectionState === "connected"} />}
              </Each>
            </View>
          </If>
          <If when={hasHistory()}>
            <Button class={`${ios ? "min-h-11" : "min-h-12"} flex-row items-center gap-2 rounded-full border border-border bg-card px-4 shadow-md active:opacity-75`}
              accessibilityLabel={t("realtime.showAlarmInfo", historyCounts())} onPress={() => historyOpen.set(true)}>
              <AppIcon name="alert-triangle" size={16} tone={historyCounts().error > 0 ? "destructive" : "warning"} />
              <Text class="text-sm font-semibold text-warning">{`${t("realtime.warning")} ${historyCounts().warning}`}</Text>
              <Text class="text-sm font-semibold text-destructive">{`${t("realtime.faultLabel")} ${historyCounts().error}`}</Text>
            </Button>
          </If>
        </View>
        <If when={hasSessions()}>
          <DeviceRail sessions={workspace.visibleSessions()} active={activeSession()}
            overview={workspace.activePage() !== "device"} t={t} locale={locale()}
            onOverview={showOverview} onList={() => deviceList.set(true)} />
        </If>
      </View>
    </NavPage>;
  }

  return <View class="flex-1 bg-background">
    <NavStack state={nav} class="flex-1">{route => {
      if (route.page === "settings") {
        return <NavPage title={t("settings.title")} class="flex-1 bg-background" headerClass={pageHeader}>
          <Scroll class="flex-1" contentClass="px-4 pt-4" contentStyle={{ paddingBottom: safeArea().bottom + 24 }}>
            <MobileSettings preferences={preferences} onHelp={openHelp} onAbout={() => aboutOpen.set(true)} />
          </Scroll>
        </NavPage>;
      }
      if (route.page === "help") return <MobileHelp topic={route.topic} preferences={preferences} onTopic={openHelp} />;
      if (route.page === "add") {
        return <MobileAddPage workspace={workspace} preferences={preferences} capabilities={capabilities()}
          initial={initialPairing()} onClose={() => nav.popToRoot()} forget={(id, name) => void chooseForget(id, name)}
          onFlow={value => { flow.set(value); if (!value) addPageClosed(); }} onPairingChange={showPairing} />;
      }
      if (route.page === "pair") {
        const current = untracked(flow);
        return current ? <MobilePairPage flow={current} /> : <NavPage class="flex-1 bg-background" headerClass={pageHeader} />;
      }
      return <Home />;
    }}</NavStack>

    <Sheet open={deviceList()} accessibilityLabel={t("mobile.deviceList")} closeOnSwipe
      onOpenChange={({ open }) => deviceList.set(open)} backdropClass="bg-overlay"
      popupClass="max-h-[75%] gap-2 rounded-t-(--radius-dialog) bg-surface px-4 pt-2" popupStyle={{ paddingBottom: safeArea().bottom + 12 }}>
      <View class="h-1.5 w-9 self-center rounded-full bg-border" accessible={false} />
      <View class="min-h-14 flex-row items-center gap-3">
        <View class="min-w-0 flex-1">
          <Text class="text-lg font-semibold text-foreground" role="header">{t("mobile.deviceList")}</Text>
          <Text class="text-[13px] text-muted-foreground">{t("mobile.deviceCount", { count: workspace.visibleSessions().length })}</Text>
        </View>
        <Action label={t("connection.close")} icon="close" iconOnly variant="quiet" onPress={() => deviceList.set(false)} />
      </View>
      <Scroll class="shrink">
        <Each of={workspace.visibleSessions()} key={session => session.profile.sessionId}>{(session, index) =>
          <DeviceListRow session={session()} index={index()} t={t} locale={locale()}
            selected={workspace.activePage() === "device" && workspace.activeSessionId() === session().profile.sessionId}
            onPress={() => openDevice(session().profile.sessionId)} />}
        </Each>
      </Scroll>
    </Sheet>

    <Sheet open={historyOpen()} accessibilityLabel={t("realtime.connectionAlerts")} closeOnSwipe
      onOpenChange={({ open }) => historyOpen.set(open)} backdropClass="bg-overlay"
      popupClass="h-[65%] rounded-t-(--radius-dialog) bg-surface pt-2" popupStyle={{ paddingBottom: safeArea().bottom }}>
      <View class="mb-1 h-1.5 w-9 self-center rounded-full bg-border" accessible={false} />
      <AlarmHistory state={alarms} preferences={preferences} sourceId={alarmSource()}
        showDeviceName={workspace.activePage() !== "device"} />
    </Sheet>

    <About open={aboutOpen()} onClose={() => aboutOpen.set(false)} preferences={preferences} />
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
  return <View class={`absolute ${ios ? "inset-x-4 rounded-2xl border border-border shadow-md" : "inset-x-0 border-t border-border"} flex-row items-center gap-2 bg-card px-2`}
    style={{ bottom: ios ? safeArea().bottom + 8 : 0, height: ios ? 56 : 64 + safeArea().bottom, paddingBottom: ios ? 0 : safeArea().bottom }}
    role="toolbar" accessibilityLabel={props.t("device.switcher")}>
    <Button class={`${ios ? "size-11" : "size-12"} items-center justify-center rounded-(--radius) border border-transparent active:opacity-60 ${props.overview ? "bg-primary/10" : ""}`}
      accessibilityLabel={props.t("nav.connectShort")} selected={props.overview} onPress={props.onOverview}>
      <AppIcon name="devices" size={22} tone={props.overview ? "primary" : "muted"} />
    </Button>
    <View class="h-7 w-px bg-border" />
    <Button class={`min-w-0 flex-1 flex-row items-center gap-2 border border-transparent px-2 active:opacity-60 ${ios ? "h-11 rounded-(--radius)" : "h-12 rounded-full"} ${props.overview ? "" : "bg-primary/10"}`}
      accessibilityLabel={`${props.t("mobile.deviceList")} · ${shown()?.profile.alias ?? ""}`} onPress={props.onList}>
      <AppIcon name={deviceIcons[type()]} size={20} tone={props.overview ? "muted" : "primary"} />
      <Text class="min-w-0 flex-1 text-[13px] font-medium text-foreground" style={{ numberOfLines: 1 }}>{shown()?.profile.alias ?? ""}</Text>
      <View class="rounded-full bg-muted px-2 py-0.5">
        <Text class="text-xs text-muted-foreground">{props.t("mobile.deviceCountShort", { count: props.sessions.length })}</Text>
      </View>
      <View class="rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
    </Button>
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
  return <Button class={`min-h-[72px] flex-row items-center gap-3 rounded-(--radius-card) border border-transparent px-2 py-2 active:bg-muted ${props.selected ? "bg-muted" : ""}`}
    accessibilityLabel={`${profile().alias} · ${status()}`} selected={props.selected} onPress={props.onPress}>
    <View class="size-11 items-center justify-center rounded-(--radius-card) bg-primary/10">
      <AppIcon name={deviceIcons[type()]} size={22} tone={fault() ? "destructive" : online() ? "primary" : "muted"} />
      <View class={`absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-surface ${fault() ? "bg-destructive" : online() ? "bg-success" : "bg-muted-foreground"}`} />
    </View>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-[15px] text-foreground" style={{ numberOfLines: 1 }}>{profile().alias}</Text>
      <Text class={`text-[13px] ${fault() ? "text-destructive" : "text-muted-foreground"}`}>{status()}</Text>
    </View>
    <If when={props.selected}><Text class="text-xs font-semibold text-primary">{props.t("mobile.currentDevice")}</Text></If>
  </Button>;
}
