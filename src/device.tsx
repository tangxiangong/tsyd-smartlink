import { Scroll, Text, View, cleanup, computed, effect, signal, type Accessor, type Signal } from "nsh";
import type { JSX } from "nsh/types";
import { DeviceBatteryDetails, DeviceHeader, DeviceUsageDetails, DeviceVersion } from "tsyd-smartlink/native";
import deviceIcon from "../shared/assets/icons/device.svg";
import disconnectIcon from "../shared/assets/icons/disconnect.svg";
import infoIcon from "../shared/assets/icons/info.svg";
import refreshIcon from "../shared/assets/icons/refresh.svg";
import { getBleBattery, getBleUsageTime } from "./lib/ble-client";
import { getWifiBattery, getWifiUsageTime } from "./lib/wifi-client";
import { isCprState } from "./lib/device-modules/cpr-state";
import { INFUSION_PUMP_DEFAULT_MODEL, isInfusionPumpState } from "./lib/device-modules/infusion-pump-state";
import { deviceRegistry, type DeviceProfile, type DeviceSession, type LogStorageStatus } from "./lib/device-kernel";
import { infusionPumpModelName, recognizedDeviceModelName } from "./lib/device-identification";
import { injectionModel, type InjectionState } from "./lib/injection-protocol";
import { recordUiErrorDiagnosticEvent } from "./lib/commands";
import type { BatteryChargeState, BatteryDetails, LogStorageInfo, UsageTimeDetails } from "./lib/types";
import { formatUsageDay, formatUsageDuration } from "./lib/usage-time";
import { userFacingErrorText } from "./lib/user-facing-error";
import type { Checkpoints } from "./checkpoints";
import { createLogController, type LogController } from "./log-controller";
import { LogView } from "./logs";
import { CprMonitor, InfusionMonitor, SyringeMonitor } from "./monitors";
import type { Preferences } from "./preferences";
import { Notice, mobile } from "./ui/controls";
import { isIos } from "./ui/appearance";
import { MobileDeviceHeader } from "./mobile/device-header";
import type { Workspace } from "./workspace";

type Tab = "monitor" | "device" | "logs";

export type DeviceExport = { id: string; controller: LogController; session: Accessor<DeviceSession> };

/** 与设备会话同寿命的日志控制器：`active` 由当前显示该设备日志的页面置位。 */
export type DeviceLogs = { controller: LogController; active: Signal<boolean> };

function logStorageOf(session: DeviceSession) {
  const state = session.moduleState;
  const cpr = isCprState(state) ? state as ReturnType<typeof import("./lib/device-modules/cpr-state").initialCprState> : null;
  const infusion = isInfusionPumpState(state) ? state as ReturnType<typeof import("./lib/device-modules/infusion-pump-state").initialInfusionPumpState> : null;
  return {
    status: (cpr?.logStorageStatus ?? infusion?.logStorageStatus ?? "loading") as LogStorageStatus,
    storage: (cpr?.logStorage ?? infusion?.logStorage ?? null) as LogStorageInfo | null,
  };
}

/**
 * 创建与会话同寿命的日志控制器。手机外壳按会话持有它：iOS 的设备页压入/弹出导航栈（含侧滑返回）
 * 会卸载页面，但已开始的导出、检查点与筛选状态不随页面卸载，也只注册一次。
 */
export function createDeviceLogs(session: Accessor<DeviceSession>, checkpoints: Checkpoints, locale: Preferences["locale"]): DeviceLogs {
  const active = signal(false);
  const controller = createLogController({
    profile: () => session().profile, active: () => active(),
    connected: () => session().connectionState === "connected",
    locale, checkpoints,
    initialStorage: () => logStorageOf(session()).storage,
    initialStorageStatus: () => logStorageOf(session()).status,
  });
  return { controller, active };
}

export function DeviceScreen(props: {
  session: DeviceSession; workspace: Workspace; checkpoints: Checkpoints; preferences: Preferences;
  /** 页面自己创建日志控制器时登记导出（桌面）。传入 `logs` 时由持有者登记，这里不再重复。 */
  registerExport?: (session: DeviceExport) => () => void;
  /** 外壳按会话持有的日志控制器（手机）；不传则随页面创建。 */
  logs?: DeviceLogs;
  /** 设备头部底边在页面内容中的位置，供浮动报警提示避开头部操作。 */
  onHeaderBottom?: (bottom: number) => void;
  /** 手机端底部设备栏和浮层占用的高度，内容滚动到底时留出这段空间。 */
  bottomInset?: number;
  /** 手机端导航栏已显示设备别名时，头部不再重复渲染别名。 */
  aliasInBar?: boolean;
  /** 手机端固定在设备头部与滚动内容之间的活动报警。 */
  alarmNotice?: JSX.Element;
}) {
  const { t, locale } = props.preferences;
  const profile = () => props.session.profile;
  const state = () => props.session.moduleState;
  const id = profile().sessionId;
  const isActive = () => props.workspace.activePage() === "device" && props.workspace.activeSessionId() === id;
  const connected = () => props.session.connectionState === "connected";
  const serial = () => profile().transport === "serial";
  const cpr = () => isCprState(state()) ? state() as ReturnType<typeof import("./lib/device-modules/cpr-state").initialCprState> : null;
  const infusion = () => isInfusionPumpState(state()) ? state() as ReturnType<typeof import("./lib/device-modules/infusion-pump-state").initialInfusionPumpState> : null;
  const injection = () => profile().profileId === 3 && state() !== null ? state() as InjectionState : null;
  const module = () => deviceRegistry.byId(props.session.moduleId);
  const moduleModel = () => {
    const device = profile();
    if (infusion()) return infusionPumpModelName(device.advertisedName) ?? INFUSION_PUMP_DEFAULT_MODEL;
    if (device.profileId === 3) return injectionModel(device.productNumber ?? device.advertisedName)?.model ?? null;
    return recognizedDeviceModelName(device.advertisedName, device.profileId);
  };
  const model = () => serial()
    ? module()?.displayName(profile(), locale()) ?? profile().advertisedName
    : moduleModel() ?? profile().advertisedName;
  const tab = signal<Tab>(serial() ? "logs" : "monitor");
  const tabs = (): { id: Tab; label: string }[] => serial() ? [] : [
    { id: "monitor", label: t("device.monitorTab") },
    { id: "device", label: t("device.deviceTab") },
    { id: "logs", label: t("device.logsTab") },
  ];
  const showMonitor = () => tab() === "monitor";
  const showLogs = () => serial() || tab() === "logs";
  /** 仅在日志页激活状态改变时通知订阅者，避免设备遥测更新反复触发弹窗入场。 */
  const logsActive = computed(() => isActive() && showLogs() && module() !== null);
  const status = (): LogStorageStatus => cpr()?.logStorageStatus ?? infusion()?.logStorageStatus ?? "loading";
  const storage = (): LogStorageInfo | null => cpr()?.logStorage ?? infusion()?.logStorage ?? null;
  // 日志控制器和连接同寿命，切换页面后导出仍可继续。外壳传入时页面只负责置位 active。
  const owned = props.logs;
  let logs: LogController;
  if (owned) {
    logs = owned.controller;
    effect(() => owned.active.set(logsActive()));
    cleanup(() => owned.active.set(false));
  } else {
    logs = createLogController({
      profile, active: logsActive, connected,
      locale, checkpoints: props.checkpoints, initialStorage: storage, initialStorageStatus: status,
    });
    if (props.registerExport) cleanup(props.registerExport({ id, controller: logs, session: () => props.session }));
  }

  const chargeState = (): BatteryChargeState | null => cpr()?.status?.chargeState ?? infusion()?.telemetry.chargeState ??
    (["notCharging", "charging", "complete"] as const)[injection()?.status?.chargeState ?? -1] ?? null;
  const batteryPercent = () => {
    const value = props.session.summary.batteryPercent;
    return value !== null && Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : null;
  };
  const batteryLabel = () => {
    if (serial()) return null;
    const value = batteryPercent();
    if (chargeState() === "charging") return value === null ? t("status.batteryChargingUnknown") : t("status.batteryChargingPercent", { percent: value });
    if (chargeState() === "complete") return value === null ? t("status.batteryCompleteUnknown") : t("status.batteryCompletePercent", { percent: value });
    return value === null ? t("status.batteryUnknown") : t("status.batteryPercent", { percent: value });
  };

  // 按会话保留已挂载的页签与日志控件，避免切换设备时丢失筛选或重读详情。
  const disconnectBusy = () => props.workspace.disconnectingSessionId() === id;
  const missing = () => <View class={`${mobile ? "mx-4 min-h-64" : "min-h-96"} items-center justify-center gap-4 rounded-(--radius-card) border border-border bg-card p-6`}>
    <Text class="rounded-full bg-warning-surface px-2 py-1 text-xs font-semibold text-warning">{`Profile ${profile().profileId}`}</Text>
    <Text class="text-xl font-semibold text-center text-foreground" role="header">{t("device.moduleMissingTitle")}</Text>
  </View>;
  const panels = () => <>
        <If when={!serial() && tab() === "device"}>
          <View role="region" accessibilityLabel={t("device.deviceTab")} focusable={isActive()}>
            <VersionInfo profile={profile()} modelName={moduleModel()} preferences={props.preferences}>
              <If when={profile().profileId === 1 && connected()}>
                <CprDeviceInfo profile={profile()} preferences={props.preferences} />
              </If>
            </VersionInfo>
          </View>
        </If>
        <If when={!serial()}>
          <View class={showMonitor() ? "" : "hidden"} role="region" accessibilityLabel={t("device.monitorTab")}
            focusable={isActive() && showMonitor()}>
            <If when={cpr()}>{state => <CprMonitor state={state()} transport={profile().transport} t={t} />}</If>
            <If when={infusion()}>{state => <InfusionMonitor state={state()} preferences={props.preferences} />}</If>
            <If when={showMonitor() ? injection() : null}>{state => <SyringeMonitor state={state()} model={profile().advertisedName}
              productNumber={profile().productNumber} online={connected()} preferences={props.preferences} />}</If>
          </View>
        </If>
        <View class={showLogs() ? "" : "hidden"} role="region" accessibilityLabel={t("device.logsTab")} focusable={logsActive()}>
          <LogView controller={logs} preferences={props.preferences} profileId={profile().profileId} connected={connected()} active={logsActive()} />
        </View>
  </>;

  if (mobile) return <View class={isActive() ? "flex-1" : "hidden"}>
    <If when={module()} else={missing()}>
      <View class={isIos ? "px-4 pb-3" : "pb-3"}>
        <MobileDeviceHeader alias={profile().alias} aliasInBar={props.aliasInBar} model={model()} preferences={props.preferences}
          status={t(`status.${props.session.connectionState}`)} connected={connected()}
          batteryLabel={batteryLabel()} batteryPercent={batteryPercent()} chargeState={chargeState()}
          tabs={tabs()} activeTab={tab()} onSelectTab={tab.set}
          disconnectLabel={t(disconnectBusy() ? "device.disconnecting" : "device.disconnect")}
          disconnectBusy={disconnectBusy()} disconnectDisabled={props.workspace.disconnectingSessionId() !== null}
          onDisconnect={() => void props.workspace.disconnectSession(id)} />
      </View>
      {props.alarmNotice}
      <Scroll class="flex-1" contentClass="gap-4 px-4" contentStyle={{ paddingBottom: props.bottomInset ?? 24 }}>
        <Notice message={props.workspace.connectionError()} tone="destructive" />
        {panels()}
      </Scroll>
    </If>
  </View>;

  return <Scroll class={isActive() ? "flex-1" : "hidden"} contentClass="p-5">
    <View class="w-full max-w-7xl self-center gap-5">
      <If when={module()} else={missing()}>
        <Notice message={props.workspace.connectionError()} tone="destructive" />
        <DeviceHeader alias={profile().alias} model={model()}
          status={t(`status.${props.session.connectionState}`)} connected={connected()}
          batteryLabel={batteryLabel()} batteryPercent={batteryPercent()} chargeState={chargeState()} visible={isActive()}
          tabs={tabs()} activeTab={tab()} onSelectTab={event => tab.set(event.tab)}
          disconnectLabel={t(disconnectBusy() ? "device.disconnecting" : "device.disconnect")}
          disconnectIcon={disconnectIcon} disconnectBusy={disconnectBusy()} disconnectDisabled={props.workspace.disconnectingSessionId() !== null}
          onDisconnect={() => void props.workspace.disconnectSession(id)}
          onLayout={({ bounds }) => { if (isActive()) props.onHeaderBottom?.(bounds.origin.y + bounds.size.height); }} />
        {panels()}
      </If>
    </View>
  </Scroll>;
}

function VersionInfo(props: { profile: DeviceProfile; modelName: string | null; preferences: Preferences; children?: JSX.Element }) {
  const { t } = props.preferences;
  const version = (value: string | number | null | undefined) => {
    const text = String(value ?? "").trim();
    return text ? `V${text.replace(/^v/i, "")}` : "--";
  };
  const fields = () => [
    { label: t("device.reportedFirmware"), value: version(props.profile.firmware) },
    { label: t("device.protocol"), value: version(props.profile.protocolVersion) },
    { label: t("device.connection"), value: props.profile.transport === "wifi" ? "Wi-Fi" : t("status.bluetooth") },
    { label: t("device.model"), value: props.modelName ?? recognizedDeviceModelName(props.profile.advertisedName, props.profile.profileId) ?? "--" },
    { label: t("device.productNumber"), value: props.profile.productNumber ?? t("device.unnumbered") },
  ];
  return <DeviceVersion title={t("device.versionInfo")} titleIcon={infoIcon}
    advertisedName={props.profile.advertisedName || props.profile.alias} fields={fields()}>
    {props.children}
  </DeviceVersion>;
}

function CprDeviceInfo(props: { profile: DeviceProfile; preferences: Preferences }) {
  const { t, locale } = props.preferences;
  const battery = signal<BatteryDetails | null>(null);
  const batteryBusy = signal(false);
  const batteryError = signal("");
  const usage = signal<UsageTimeDetails | null>(null);
  const usageBusy = signal(false);
  const usageFailed = signal(false);
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function readBattery() {
    if (batteryBusy()) return;
    batteryBusy.set(true);
    batteryError.set("");
    battery.set(null);
    try {
      const read = props.profile.transport === "bluetooth" ? getBleBattery : getWifiBattery;
      const value = await read(props.profile.address);
      if (!disposed) battery.set(value);
    } catch (error) {
      if (disposed) return;
      void recordUiErrorDiagnosticEvent("batteryRead", error);
      batteryError.set(userFacingErrorText(locale(), error, "batteryRead"));
    } finally {
      if (!disposed) batteryBusy.set(false);
    }
  }

  async function readUsage() {
    if (usageBusy()) return;
    usageBusy.set(true);
    usageFailed.set(false);
    usage.set(null);
    try {
      const read = props.profile.transport === "bluetooth" ? getBleUsageTime : getWifiUsageTime;
      for (let attempt = 0; attempt < 5 && !disposed; attempt++) {
        const value = await read(props.profile.address);
        if (disposed) return;
        if (value.status !== "loading") { usage.set(value); return; }
        if (attempt < 4) await new Promise<void>(resolve => setTimeout(resolve, 1000));
      }
      if (!disposed) usageFailed.set(true);
    } catch { if (!disposed) usageFailed.set(true); }
    finally { if (!disposed) usageBusy.set(false); }
  }

  const health = () => battery()?.stateOfHealthPercent ?? null;
  const healthLabel = () => t(health() === null ? "battery.healthUnknown" : health()! >= 80 ? "battery.healthGood" :
    health()! >= 60 ? "battery.healthWatch" : "battery.healthPoor");
  const capacity = () => {
    const data = battery();
    if (data?.remainingCapacityMah == null || data.fullChargeCapacityMah == null || data.fullChargeCapacityMah <= 0) return null;
    return Math.max(0, Math.min(100, 100 * data.remainingCapacityMah / data.fullChargeCapacityMah));
  };
  const usageStatus = computed(() => usageBusy() ? "usage.loading" : usageFailed() || !usage() ||
    usage()?.status === "storageError" && usage()?.totalSeconds == null ? "usage.readFailed" :
      usage()?.status === "storageError" ? "usage.saveFailed" : "usage.ready");
  const displayNumber = (value: number | null | undefined) => value == null ? "--" : String(value);
  const fullCapacity = () => {
    const value = battery()?.fullChargeCapacityMah;
    return value == null ? "--" : `${value} ${t("battery.capacityUnit")}`;
  };

  void readBattery();
  void readUsage();
  return <>
    <DeviceBatteryDetails title={t("battery.title")} titleIcon={deviceIcon} detailsTitle={t("battery.details")}
      healthTitle={t("battery.health")} healthPercent={health()} healthLabel={healthLabel()}
      cycles={{ label: t("battery.cycles"), value: displayNumber(battery()?.cycleCount) }} cyclesUnit={t("battery.cyclesUnit")}
      remaining={{ label: t("battery.remainingCapacity"), value: displayNumber(battery()?.remainingCapacityMah) }}
      capacityUnit={t("battery.capacityUnit")} fullCharge={{ label: t("battery.fullChargeCapacity"), value: fullCapacity() }}
      capacityLabel={t("battery.capacity")} capacityPercent={capacity()} error={batteryError()} busy={batteryBusy()}
      unavailable={!batteryBusy() && !batteryError() && (!battery() || Object.values(battery()!).every(value => value === null)) ? t("battery.unavailable") : ""}
      refreshLabel={t(batteryBusy() ? "battery.refreshing" : "battery.refresh")} refreshIcon={refreshIcon}
      onRefresh={() => void readBattery()} />
    <DeviceUsageDetails title={t("usage.title")} description={t("usage.description")} status={t(usageStatus())}
      statusWarning={usageStatus() === "usage.readFailed" || usageStatus() === "usage.saveFailed"}
      today={{ label: t("usage.today"), value: formatUsageDuration(usage()?.daySeconds[6]) }}
      total={{ label: t("usage.total"), value: formatUsageDuration(usage()?.totalSeconds) }}
      weekTitle={t("usage.week")} week={Array.from({ length: 7 }, (_, index) => ({
        label: usage() ? formatUsageDay(usage()!.firstDay + index) : "--",
        value: formatUsageDuration(usage()?.daySeconds[index]),
      }))}
      refreshLabel={t(usageBusy() ? "battery.refreshing" : "battery.refresh")} refreshIcon={refreshIcon} busy={usageBusy()}
      onRefresh={() => void readUsage()} />
  </>;
}
