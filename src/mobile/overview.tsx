import { Text, View, type JSX } from "nsh";
import type { DeviceSession } from "../lib/device-kernel";
import { identifyDevice } from "../lib/device-identification";
import { bluetoothKindAvailable, type HostLinkCapabilities } from "../lib/host-capabilities";
import { rssiSignal, type SignalLevel } from "../lib/signal";
import { trustedBluetoothBlockReason } from "../lib/trusted-device-status";
import type { ConnectionKind } from "../lib/types";
import type { PairingTarget } from "../connection";
import { createTrustedDevices, deviceIcons, runTones, signalBars, signalLabels } from "../overview";
import type { Preferences } from "../preferences";
import { Action, Badge, Notice, touchTargetHeight, Tap } from "../ui/controls";
import { AppIcon, type AppIconName, type Tone } from "../ui/AppIcon";
import { continuousCornerStyle, isIos } from "../ui/appearance";
import type { Workspace } from "../workspace";

const ios = isIos;
const cardBorder = ios ? "" : "border border-border";
const presenceStrip: Record<"connected" | "online" | "offline", string> = {
  connected: "bg-success", online: "bg-info", offline: "bg-border",
};
const signalColors: Record<SignalLevel, string> = {
  unknown: "bg-muted-foreground", weak: "bg-warning", medium: "bg-primary", strong: "bg-success",
};

/** 手机总览：标题行、状态统计、已信任设备、当前连接自上而下排列；iOS 为无外描边分组卡片，Android 为 Material 3 卡片。 */
export function MobileOverview(props: {
  workspace: Workspace; preferences: Preferences; capabilities: HostLinkCapabilities | null;
  openAdd: (initial?: PairingTarget) => void; forget: (id: string, name: string) => void; busy: boolean;
  onSettings: () => void; onGuide: () => void;
  /** iOS：标题、添加与设置已在系统大标题导航栏中，不再画页面内标题行。 */
  headerInBar?: boolean;
}) {
  const workspace = props.workspace;
  const { t, locale } = props.preferences;
  const trusted = createTrustedDevices(props);
  const sessions = workspace.visibleSessions;
  const running = () => trusted.online().filter(session => session.summary.runState === "running").length;
  const alarmed = () => trusted.online().filter(session => session.summary.alarmCount > 0).length;
  const trustedCount = () => trusted.bluetooth().length + trusted.wifi().length;
  const firstRun = () => sessions().length === 0 && trustedCount() === 0;
  const bluetoothBlocked = () => !bluetoothKindAvailable(props.capabilities);

  function addWith(kind: ConnectionKind) {
    workspace.changeConnectionKind(kind);
    props.openAdd();
  }

  return <View class="gap-6">
    <If when={!props.headerInBar}><View class="min-h-14 flex-row items-center justify-between gap-3">
      <Text class={`min-w-0 flex-1 text-foreground ${ios ? "text-[30px] font-bold" : "text-2xl font-medium"}`} role="header">
        {t("nav.connectShort")}
      </Text>
      <View class="shrink-0 flex-row items-center gap-1">
        <Action label={t("overview.add")} icon="plus" variant="outline" disabled={props.busy || workspace.isConnecting()}
          onPress={() => props.openAdd()} />
        <Action label={t("settings.title")} icon="settings" iconOnly variant="quiet" onPress={props.onSettings} />
      </View>
    </View></If>
    <Notice message={!props.busy ? workspace.connectionError() : ""} tone="destructive" />

    <View class={`flex-row rounded-(--radius-card) ${cardBorder} bg-card py-4`} style={continuousCornerStyle}
      role="group" accessibilityLabel={t("overview.stats")}>
      <Stat label={t("overview.online")} value={trusted.online().length} tone="primary" />
      <View class="w-px bg-border" />
      <Stat label={t("overview.running")} value={running()} tone={running() > 0 ? "success" : undefined} />
      <View class="w-px bg-border" />
      <Stat label={t("overview.alarms")} value={alarmed()} tone={alarmed() > 0 ? "destructive" : undefined} />
    </View>

    <If when={firstRun()}>
      <View class="gap-3">
        <SectionTitle title={t("overview.emptyTitle")} />
        <Text class="px-1 text-sm leading-5 text-muted-foreground">{t("mobile.emptyDescription")}</Text>
        <View class={`overflow-hidden rounded-(--radius-card) ${cardBorder} bg-card`} style={continuousCornerStyle}>
          <MethodRow icon="bluetooth" title={t("status.bluetooth")}
            description={bluetoothBlocked() ? t("connection.wifiCapabilityBluetoothUnavailable") : t("overview.method.bluetooth")}
            warning={bluetoothBlocked()} disabled={props.busy || bluetoothBlocked()} onPress={() => addWith("bluetooth")} />
          <View class={`${ios ? "ml-16" : ""} h-px bg-border`} />
          <MethodRow icon="wifi" title="Wi-Fi" description={t("overview.method.wifi")}
            disabled={props.busy} onPress={() => addWith("wifi")} />
        </View>
        <Tap class={`${touchTargetHeight} flex-row items-center gap-1 self-start rounded-(--radius) px-1 `}
          accessibilityLabel={t("overview.guide")} onPress={props.onGuide}>
          <Text class="text-[15px] font-semibold text-primary">{t("overview.guide")}</Text>
          <AppIcon name="arrow" size={16} tone="primary" />
        </Tap>
      </View>
    </If>

    <If when={trustedCount() > 0}>
      <View class="gap-3">
        <SectionTitle title={t("overview.trustedDevices")} action={
          <Action label={t("overview.refreshPresence")} icon="refresh" variant="quiet" busy={workspace.isRefreshing()}
            disabled={workspace.isRefreshing() || trusted.disabled()} onPress={() => void workspace.refresh()} />
        } />
        <Notice message={workspace.wifiPresenceError()} tone="warning" />
        <Each of={trusted.bluetooth()} key={row => row.trustedDevice.peripheralId}>{row => {
          const device = () => row().trustedDevice;
          const block = () => trustedBluetoothBlockReason(row().presence, props.capabilities);
          const type = () => identifyDevice(device().advertisedName, locale());
          const connecting = () => trusted.busyId() === device().peripheralId;
          const offline = () => block() === "adapterUnavailable" || row().presence === "offline";
          const presence = () => t(`overview.presence.${block() === "adapterUnavailable" ? "adapterUnavailable" : row().presence}`);
          return <TrustedCard preferences={props.preferences} title={device().alias || type().displayName}
            description={device().advertisedName} icon={deviceIcons[type().type]} transport="bluetooth"
            strip={offline() ? "offline" : row().presence} metadata={t("overview.lastConnected", { time: trusted.time(device().lastConnectedAt) })}
            signal={rssiSignal(row().scannedDevice?.rssi)} status={connecting() ? t("overview.connecting") : presence()}
            tone={connecting() ? "primary" : row().presence === "connected" ? "success" : offline() ? "muted" : "info"}
            open={Boolean(row().sessionId)} busy={connecting()} offline={offline()}
            primaryLabel={row().sessionId ? t("device.open") : offline() ? presence() : t("overview.quickConnect")}
            primaryDisabled={!row().sessionId && (trusted.disabled() || block() !== null)}
            onPrimary={() => {
              if (row().sessionId) workspace.openSession(row().sessionId!);
              else if (row().scannedDevice) void trusted.connectBluetooth(row().scannedDevice!, device().alias);
            }}
            forgetDisabled={trusted.disabled()} onForget={() => props.forget(device().peripheralId, device().alias)} />;
        }}</Each>
        <Each of={trusted.wifi()} key={device => device.deviceId}>{device => {
          const id = () => `wifi:${device().deviceId}`;
          const session = () => trusted.trustedSessionIds().get(id());
          const reachable = () => workspace.reachableWifiDeviceIds().includes(device().deviceId);
          const connecting = () => trusted.busyId() === id();
          const type = () => identifyDevice(device().advertisedName, locale(), device().profileId ?? undefined);
          return <TrustedCard preferences={props.preferences} title={device().alias || type().displayName}
            description={device().productNumber ?? type().displayName} icon={deviceIcons[type().type]} transport="wifi"
            strip={session() ? "connected" : reachable() ? "online" : "offline"}
            metadata={t("overview.lastConnected", { time: trusted.time(device().lastConnectedAt) })}
            status={t(connecting() ? "overview.connecting" : session() ? "overview.presence.connected" : reachable() ? "overview.presence.online" : "overview.presence.offline")}
            tone={connecting() ? "primary" : session() ? "success" : reachable() ? "info" : "muted"}
            open={Boolean(session())} busy={connecting()} offline={!session() && !reachable()}
            primaryLabel={t(session() ? "device.open" : reachable() ? "overview.quickConnect" : "overview.presence.offline")}
            primaryDisabled={!session() && (trusted.disabled() || !reachable())}
            onPrimary={() => { if (session()) workspace.openSession(session()!); else void trusted.connectWifi(device()); }}
            forgetDisabled={trusted.disabled()} onForget={() => props.forget(id(), device().alias)} />;
        }}</Each>
      </View>
    </If>

    <If when={!firstRun()}>
      <View class="gap-3">
        <SectionTitle title={t("overview.activeConnections")} />
        <If when={sessions().length > 0} else={
          <Tap class={`min-h-32 items-center justify-center gap-3 rounded-(--radius-card) ${cardBorder} bg-card p-6 `}
            style={continuousCornerStyle}
            accessibilityLabel={`${t("overview.emptyTitle")} · ${t("overview.addDevice")}`} disabled={props.busy}
            onPress={() => props.openAdd()}>
            <View class="size-12 items-center justify-center rounded-full bg-muted">
              <AppIcon name="devices" size={24} tone="muted" />
            </View>
            <Text class="text-sm font-semibold text-foreground">{t("overview.emptyTitle")}</Text>
            <Text class="text-[13px] font-medium text-primary">{t("overview.addDevice")}</Text>
          </Tap>
        }>
          <Each of={sessions()} key={session => session.profile.sessionId}>{session =>
            <SessionCard session={session()} workspace={workspace} preferences={props.preferences} forget={props.forget} />}
          </Each>
        </If>
      </View>
    </If>
  </View>;
}

function Stat(props: { label: string; value: number; tone?: Tone }) {
  const color = () => props.tone === "primary" ? "text-primary" : props.tone === "success" ? "text-success"
    : props.tone === "destructive" ? "text-destructive" : "text-foreground";
  return <View class="min-w-0 flex-1 items-center gap-1 px-2" accessible accessibilityLabel={`${props.label} ${props.value}`}>
    <Text class={`text-2xl font-semibold tabular-nums ${color()}`}>{String(props.value)}</Text>
    <Text class="text-xs font-medium text-muted-foreground" style={{ numberOfLines: 1 }}>{props.label}</Text>
  </View>;
}

function SectionTitle(props: { title: string; action?: JSX.Element }) {
  return <View class="min-h-8 flex-row items-center justify-between gap-3 px-1">
    <Text class={ios ? "text-[13px] font-medium text-muted-foreground" : "text-sm font-medium text-primary"} role="header">{props.title}</Text>
    {props.action}
  </View>;
}

function MethodRow(props: {
  icon: AppIconName; title: string; description: string; warning?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return <Tap feedback="wash" class="min-h-[72px] flex-row items-center gap-3 px-4 py-3 "
    accessibilityLabel={`${props.title} · ${props.description}`} disabled={props.disabled} onPress={props.onPress}>
    <View class="size-10 shrink-0 items-center justify-center rounded-(--radius) bg-primary/10" style={continuousCornerStyle}>
      <AppIcon name={props.icon} tone="primary" />
    </View>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-[15px] font-semibold text-foreground">{props.title}</Text>
      <Text class={`text-[13px] leading-5 ${props.warning ? "text-warning" : "text-muted-foreground"}`}>{props.description}</Text>
    </View>
    {/* 进入下一层的箭头是 iOS 惯例，Material 列表不画。 */}
    <If when={ios}><View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View></If>
  </Tap>;
}

function SignalBars(props: { level: SignalLevel; label: string }) {
  const strength = () => signalBars[props.level];
  return <View class="flex-row items-end gap-0.5" accessible accessibilityLabel={props.label}>
    <Each of={[6, 9, 12]}>{(height, index) => <View
      class={`w-1 rounded-sm ${signalColors[props.level]} ${index() < strength() ? "" : "opacity-20"}`} style={{ height: height() }} />}</Each>
  </View>;
}

function TrustedCard(props: {
  preferences: Preferences; title: string; description: string; icon: AppIconName; transport: "bluetooth" | "wifi";
  strip: "connected" | "online" | "offline"; metadata: string; signal?: SignalLevel; status: string; tone: Tone;
  open: boolean; busy: boolean; offline: boolean; primaryLabel: string; primaryDisabled: boolean; onPrimary: () => void;
  forgetDisabled: boolean; onForget: () => void;
}) {
  const { t } = props.preferences;
  return <View class={`flex-row overflow-hidden rounded-(--radius-card) ${cardBorder} ${props.offline ? "bg-surface-muted" : "bg-card"}`}
    style={continuousCornerStyle}
    role="group" accessibilityLabel={`${props.title} · ${props.status}`}>
    <View class={`w-1 ${presenceStrip[props.strip]}`} accessible={false} />
    <View class="min-w-0 flex-1 gap-3 py-3 pl-3 pr-4">
      <View class="flex-row items-center gap-3">
        <View class={`size-11 shrink-0 items-center justify-center rounded-(--radius-card) ${props.offline ? "bg-muted" : "bg-primary/10"}`} style={continuousCornerStyle}>
          <AppIcon name={props.icon} size={24} tone={props.offline ? "muted" : "primary"} />
        </View>
        <View class="min-w-0 flex-1 gap-0.5">
          <Text class="text-[15px] font-semibold text-foreground" style={{ numberOfLines: 1 }}>{props.title}</Text>
          <Text class="text-[13px] text-muted-foreground" style={{ numberOfLines: 1 }}>{props.description}</Text>
        </View>
        <Badge label={props.status} tone={props.tone} />
      </View>
      <View class="flex-row items-center gap-2 border-t border-border pt-3">
        <AppIcon name={props.transport} size={16} tone="muted" />
        <Text class="min-w-0 flex-1 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>{props.metadata}</Text>
        <If when={props.signal}>{level => <SignalBars level={level()} label={t(signalLabels[level()])} />}</If>
        <Action label={t("device.forget")} icon="trash" iconOnly variant="danger" disabled={props.forgetDisabled} onPress={props.onForget} />
        <Action label={props.primaryLabel} icon={props.open ? "arrow" : undefined} busy={props.busy}
          variant={props.open || props.primaryDisabled ? "outline" : "primary"} disabled={props.primaryDisabled} onPress={props.onPrimary} />
      </View>
    </View>
  </View>;
}

function SessionCard(props: {
  session: DeviceSession; workspace: Workspace; preferences: Preferences; forget: (id: string, name: string) => void;
}) {
  const { t, locale } = props.preferences;
  const profile = () => props.session.profile;
  const summary = () => props.session.summary;
  const type = () => identifyDevice(profile().advertisedName, locale(), profile().profileId);
  const disconnecting = () => props.workspace.disconnectingSessionId() === profile().sessionId;
  const open = () => props.workspace.openSession(profile().sessionId);
  return <View class={`overflow-hidden rounded-(--radius-card) ${cardBorder} bg-card`} style={continuousCornerStyle}>
    <Tap feedback="wash" class="flex-row items-center gap-3 p-4 "
      accessibilityLabel={`${t("device.open")} ${profile().alias}`} onPress={open}>
      <View class="size-12 shrink-0 items-center justify-center rounded-(--radius-card) bg-primary/10" style={continuousCornerStyle}>
        <AppIcon name={deviceIcons[type().type]} size={26} tone="primary" />
      </View>
      <View class="min-w-0 flex-1 gap-1">
        <View class="min-w-0 flex-row items-center gap-2">
          <Text class="min-w-0 shrink text-[15px] font-semibold text-foreground" style={{ numberOfLines: 1 }}>{profile().alias || type().displayName}</Text>
          <Badge label={t(`device.state.${summary().runState}`)} tone={runTones[summary().runState]} />
        </View>
        <Text class="text-[13px] text-muted-foreground" style={{ numberOfLines: 1 }}>{profile().productNumber ?? type().displayName}</Text>
      </View>
      <If when={ios}><View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View></If>
    </Tap>
    <View class="min-h-12 flex-row items-center gap-2 border-t border-border px-4">
      <AppIcon name={profile().transport === "bluetooth" ? "bluetooth" : "wifi"} size={16} tone="muted" />
      <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
        {profile().transport === "bluetooth" ? t("status.bluetooth") : "Wi-Fi"}
        {summary().alarmCount > 0 ? ` · ${t("status.activeAlarms", { count: summary().alarmCount })}` : ""}
      </Text>
      <If when={profile().trustedDeviceId}>{id => (
        <Action label={t("device.forget")} icon="trash" iconOnly variant="danger"
          disabled={props.workspace.disconnectingSessionId() !== null} onPress={() => props.forget(id(), profile().alias)} />
      )}</If>
      <Action label={t(disconnecting() ? "device.disconnecting" : "device.disconnect")} icon="disconnect" variant="danger-outline"
        busy={disconnecting()} disabled={props.workspace.disconnectingSessionId() !== null}
        onPress={() => void props.workspace.disconnectSession(profile().sessionId)} />
    </View>
  </View>;
}
