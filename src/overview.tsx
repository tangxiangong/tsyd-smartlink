import { computed, signal, type JSX } from "nsh";
import { OverviewDeviceRow, OverviewFrame, OverviewMethod } from "tsyd-smartlink/native";
import { identifyDevice } from "./lib/device-identification";
import type { DeviceSession } from "./lib/device-kernel";
import { bluetoothKindAvailable, type HostLinkCapabilities } from "./lib/host-capabilities";
import type { HelpTopicId } from "./lib/help-content";
import { buildTrustedDeviceAvailability, trustedBluetoothBlockReason } from "./lib/trusted-device-status";
import type { BleDevice, ConnectionKind, TrustedWifiDevice } from "./lib/types";
import { trustedLanTarget, type PairingTarget } from "./connection";
import type { Preferences } from "./preferences";
import { appIconAsset, type AppIconName } from "./ui/AppIcon";
import type { Workspace } from "./workspace";
import { rssiSignal } from "./lib/signal";

export const deviceIcons = {
  cpr: "cpr-device", infusionPump: "infusion-pump", injectionPump: "injection-pump", unknown: "device",
} satisfies Record<ReturnType<typeof identifyDevice>["type"], AppIconName>;

export const signalBars = { weak: 1, medium: 2, strong: 3, unknown: 0 } as const;
export const signalLabels = { weak: "connection.signalWeak", medium: "connection.signalMedium", strong: "connection.signalStrong", unknown: "connection.signalUnknown" } as const;
export const runTones = { idle: "muted", running: "success", paused: "warning", fault: "destructive", unknown: "info" } as const;

export function Overview(props: {
  workspace: Workspace; preferences: Preferences; capabilities: HostLinkCapabilities | null;
  openAdd: (initial?: PairingTarget) => void; forget: (id: string, name: string) => void; busy: boolean;
  onHelp: (topic: HelpTopicId) => void; notices?: JSX.Element;
}) {
  const workspace = props.workspace;
  const { t, locale } = props.preferences;
  const { busyId, online, trustedSessionIds, bluetooth, wifi, time, disabled, connectBluetooth, connectWifi } =
    createTrustedDevices(props);
  const methods = (): { id: ConnectionKind; title: string; icon: AppIconName; unavailable: string | null }[] => [
    { id: "bluetooth", title: t("status.bluetooth"), icon: "bluetooth",
      unavailable: bluetoothKindAvailable(props.capabilities) ? null : t("connection.wifiCapabilityBluetoothUnavailable") },
    { id: "wifi", title: "Wi-Fi", icon: "wifi", unavailable: null },
    { id: "serial", title: t("serial.label"), icon: "link", unavailable: null },
  ];
  function addWith(kind: ConnectionKind) {
    workspace.changeConnectionKind(kind);
    props.openAdd();
  }

  return <OverviewFrame title={t("nav.connectShort")} addLabel={t("overview.add")} statsLabel={t("overview.stats")} addIcon={appIconAsset("plus")}
    addDisabled={props.busy || workspace.isConnecting()} onAdd={() => props.openAdd()}
    anchoredNotices={props.notices} connectionError={!props.busy ? workspace.connectionError() : ""}
    onlineLabel={t("overview.online")} online={online().length}
    runningLabel={t("overview.running")} running={online().filter(session => session.summary.runState === "running").length}
    alarmedLabel={t("overview.alarms")} alarmed={online().filter(session => session.summary.alarmCount > 0).length}
    activeTitle={t("overview.activeConnections")}
    activeEmpty={workspace.visibleSessions().length === 0 ? t("overview.emptyTitle") : null}
    emptyIcon={appIconAsset("devices")} emptyDescription={t("overview.emptyDescription")}
    methodsLabel={t("connection.kind")} guideLabel={t("overview.guide")} stepsTitle={t("overview.stepsTitle")}
    steps={(["choose", "verify", "open"] as const).map(step => ({
      title: t(`overview.step.${step}`), description: t(`overview.step.${step}Description`),
    }))}
    guideIcon={appIconAsset("arrow")} onGuide={() => props.onHelp("start")}
    methodItems={
      <Each of={methods()} key={method => method.id}>{method =>
        <OverviewMethod title={method().title} description={t(`overview.method.${method().id}`)} unavailable={method().unavailable}
          icon={appIconAsset(method().icon)} arrowIcon={appIconAsset("arrow")}
          disabled={props.busy || workspace.isConnecting() || method().unavailable !== null}
          onPress={() => addWith(method().id)} />}
      </Each>
    }
    activeItems={
      <Each of={workspace.visibleSessions()} key={session => session.profile.sessionId}>{session =>
        <ConnectedRow session={session()} workspace={workspace} preferences={props.preferences} forget={props.forget} />}
      </Each>
    }
    trustedTitle={t("overview.trustedDevices")} wifiPresenceError={workspace.wifiPresenceError()}
    trustedEmpty={bluetooth().length + wifi().length === 0 ? t("overview.noTrustedDevices") : null}
    refreshLabel={t("overview.refreshPresence")} refreshing={workspace.isRefreshing()}
    refreshIcon={appIconAsset("refresh")} refreshDisabled={workspace.isRefreshing() || disabled()}
    onRefresh={() => void workspace.refresh()}
    trustedItems={<>
      <Each of={bluetooth()} key={row => row.trustedDevice.peripheralId}>{row => {
        const device = () => row().trustedDevice;
        const block = () => trustedBluetoothBlockReason(row().presence, props.capabilities);
        const deviceType = () => identifyDevice(device().advertisedName, locale());
        const connecting = () => busyId() === device().peripheralId;
        const offline = () => block() === "adapterUnavailable" || row().presence === "offline";
        const signalLevel = () => rssiSignal(row().scannedDevice?.rssi);
        const presenceLabel = () => t(`overview.presence.${block() === "adapterUnavailable" ? "adapterUnavailable" : row().presence}`);
        return <OverviewDeviceRow trusted offline={offline()} busy={connecting()}
          title={device().alias || deviceType().displayName} icon={appIconAsset(deviceIcons[deviceType().type])}
          description={device().advertisedName} transportIcon={appIconAsset("bluetooth")}
          metadata={t("overview.lastConnected", { time: time(device().lastConnectedAt) })}
          signalBars={signalBars[signalLevel()]} signalLabel={t(signalLabels[signalLevel()])}
          status={connecting() ? t("overview.connecting") : presenceLabel()}
          tone={connecting() ? "primary" : row().presence === "connected" ? "success" : offline() ? "muted" : "info"}
          openAction={Boolean(row().sessionId)} openIcon={appIconAsset("arrow")}
          primaryLabel={row().sessionId ? t("device.open") : connecting() ? t("overview.connecting") : offline() ? presenceLabel() : t("overview.quickConnect")}
          primaryDisabled={!row().sessionId && (disabled() || block() !== null)}
          onPrimary={() => {
            if (row().sessionId) workspace.openSession(row().sessionId!);
            else if (row().scannedDevice) void connectBluetooth(row().scannedDevice!, device().alias);
          }}
          secondaryLabel={t("device.forget")} secondaryIcon={appIconAsset("trash")} secondaryDisabled={disabled()}
          onSecondary={() => props.forget(device().peripheralId, device().alias)} />;
      }}</Each>
      <Each of={wifi()} key={device => device.deviceId}>{device => {
        const id = () => `wifi:${device().deviceId}`;
        const session = () => trustedSessionIds().get(id());
        const reachable = () => workspace.reachableWifiDeviceIds().includes(device().deviceId);
        const connecting = () => busyId() === id();
        const deviceType = () => identifyDevice(device().advertisedName, locale(), device().profileId ?? undefined);
        return <OverviewDeviceRow trusted offline={!session() && !reachable()} busy={connecting()}
          title={device().alias || deviceType().displayName} icon={appIconAsset(deviceIcons[deviceType().type])}
          description={device().productNumber ?? deviceType().displayName}
          transportIcon={appIconAsset("wifi")} metadata={t("overview.lastConnected", { time: time(device().lastConnectedAt) })}
          status={t(connecting() ? "overview.connecting" : session() ? "overview.presence.connected" : reachable() ? "overview.presence.online" : "overview.presence.offline")}
          tone={connecting() ? "primary" : session() ? "success" : reachable() ? "info" : "muted"}
          openAction={Boolean(session())} openIcon={appIconAsset("arrow")}
          primaryLabel={t(session() ? "device.open" : connecting() ? "overview.connecting" : reachable() ? "overview.quickConnect" : "overview.presence.offline")}
          primaryDisabled={!session() && (disabled() || !reachable())}
          onPrimary={() => { if (session()) workspace.openSession(session()!); else void connectWifi(device()); }}
          secondaryLabel={t("device.forget")} secondaryIcon={appIconAsset("trash")} secondaryDisabled={disabled()}
          onSecondary={() => props.forget(id(), device().alias)} />;
      }}</Each>
    </>}
  />;
}

/** 桌面与手机总览共用的已信任设备状态和快速连接操作。 */
export function createTrustedDevices(props: {
  workspace: Workspace; preferences: Preferences; openAdd: (initial?: PairingTarget) => void; busy: boolean;
}) {
  const workspace = props.workspace;
  const busyId = signal<string | null>(null);
  const online = computed(() => workspace.visibleSessions().filter(session => session.connectionState === "connected"));
  const trustedSessionIds = computed(() => new Map(online().flatMap(session => session.profile.trustedDeviceId ?
    [[session.profile.trustedDeviceId, session.profile.sessionId] as const] : [])));
  const bluetooth = computed(() => buildTrustedDeviceAvailability(workspace.trustedDevices(), workspace.bluetoothDevices(), trustedSessionIds()));
  const wifi = workspace.trustedWifiDevices;
  const time = (value: string) => {
    if (!value) return "--";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value
      : new Intl.DateTimeFormat(props.preferences.locale(), { dateStyle: "medium", timeStyle: "short" }).format(date);
  };
  const disabled = () => busyId() !== null || workspace.isConnecting() || props.busy;

  async function connectBluetooth(device: BleDevice, name: string) {
    if (disabled()) return;
    busyId.set(device.peripheralId);
    try {
      const status = await workspace.connectBluetooth(device, name, undefined, true);
      if (status === "pairing-required") props.openAdd({ transport: "bluetooth", device });
    } finally { busyId.set(null); }
  }
  async function connectWifi(device: TrustedWifiDevice) {
    if (disabled()) return;
    busyId.set(`wifi:${device.deviceId}`);
    try {
      if (await workspace.connectTrustedWifi(device) === "pairing-required") {
        const target = trustedLanTarget(device);
        if (target) props.openAdd(target);
      }
    } finally { busyId.set(null); }
  }
  return { busyId, online, trustedSessionIds, bluetooth, wifi, time, disabled, connectBluetooth, connectWifi };
}

function ConnectedRow(props: {
  session: DeviceSession; workspace: Workspace; preferences: Preferences; forget: (id: string, name: string) => void;
}) {
  const { t, locale } = props.preferences;
  const profile = () => props.session.profile;
  const summary = () => props.session.summary;
  const deviceType = () => identifyDevice(profile().advertisedName, locale(), profile().profileId);
  const disconnecting = () => props.workspace.disconnectingSessionId() === profile().sessionId;
  return <OverviewDeviceRow title={deviceType().displayName} icon={appIconAsset(deviceIcons[deviceType().type])}
    description={profile().productNumber ?? deviceType().displayName}
    metadata={profile().transport === "serial" ? t("serial.label") : profile().transport === "bluetooth" ? t("status.bluetooth") : "Wi-Fi"}
    status={profile().transport === "serial" ? t("status.connected") : t(`device.state.${summary().runState}`)}
    tone={profile().transport === "serial" ? "success" : runTones[summary().runState]}
    primaryLabel={t("device.open")} openIcon={appIconAsset("arrow")}
    onPrimary={() => props.workspace.openSession(profile().sessionId)}
    busy={disconnecting()} secondaryLabel={t(disconnecting() ? "device.disconnecting" : "device.disconnect")}
    secondaryIcon={appIconAsset("disconnect")} secondaryDisabled={props.workspace.disconnectingSessionId() !== null}
    onSecondary={() => void props.workspace.disconnectSession(profile().sessionId)}
    forgetLabel={profile().trustedDeviceId ? t("device.forget") : null} forgetIcon={appIconAsset("trash")}
    onForget={() => {
      const id = profile().trustedDeviceId;
      if (id) props.forget(id, profile().alias);
    }} />;
}
