import { Scroll, Text, View, cleanup, computed, effect, platform, signal, type JSX } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { disconnectBleDevice } from "./lib/ble-client";
import { defaultDeviceAlias, identifyDevice, type DeviceType } from "./lib/device-identification";
import { autoScannedList, pairingDialogRequiresAlias, requiresPairingDialog } from "./lib/device-selection";
import {
  bluetoothKindAvailable, fallbackConnectionKind, hostWifiAdapterMissing, type HostLinkCapabilities,
} from "./lib/host-capabilities";
import { serialPorts } from "./lib/serial-client";
import { rssiSignal, type SignalLevel } from "./lib/signal";
import { recordUiErrorDiagnosticEvent } from "./lib/commands";
import type { BleDevice, ConnectionKind, LanWifiDevice, TrustedWifiDevice } from "./lib/types";
import { userFacingErrorText } from "./lib/user-facing-error";
import { scanLanWifiDevices } from "./lib/wifi-client";
import {
  wifiOnboardingClient, type WifiOnboardingErrorCode, type WifiOnboardingMethod,
  type WifiOnboardingSoftApDevice, type WifiOnboardingUnavailableReasonCode,
} from "./lib/wifi-onboarding-client";
import {
  allocateWifiOnboardingGeneration, WifiOnboardingController, type WifiOnboardingTelemetryConnector,
} from "./lib/wifi-onboarding-controller";
import type { I18nKey } from "./lib/i18n";
import { Action, Badge, CheckOption, Choice, Copy, EmptyState, Field, Modal, Notice, ProgressBar, Section, Segments, mobile, type Option } from "./ui/controls";
import { AppIcon, type AppIconName } from "./ui/AppIcon";
import type { Preferences } from "./preferences";
import type { Workspace } from "./workspace";

const errors: Record<WifiOnboardingErrorCode, I18nKey> = {
  interfaceUnavailable: "connection.wifiOnboardingInterfaceUnavailable",
  deviceNotReceived: "connection.wifiOnboardingDeviceNotReceived",
  pairingPinInvalid: "connection.wifiOnboardingPairingPinInvalid",
  pairingPinLocked: "connection.wifiOnboardingPairingPinLocked",
  wifiCredentialsRejected: "connection.wifiOnboardingCredentialsRejected",
  hostWifiCredentialsUnavailable: "connection.wifiOnboardingHostCredentialsUnavailable",
  targetWifiBandUnsupported: "connection.wifiOnboardingTargetBandUnsupported",
  targetWifiNotFound: "connection.wifiOnboardingTargetNotFound",
  deviceWifiScanFailed: "connection.wifiOnboardingDeviceScanFailed",
  wifiAuthenticationFailed: "connection.wifiOnboardingAuthenticationFailed",
  wifiAssociationFailed: "connection.wifiOnboardingAssociationFailed",
  wifiDhcpFailed: "connection.wifiOnboardingDhcpFailed",
  wifiSecurityUnsupported: "connection.wifiOnboardingSecurityUnsupported",
  wifiModuleUnavailable: "connection.wifiOnboardingModuleUnavailable",
  wifiModeUnsupported: "connection.wifiOnboardingModeUnsupported",
  wifiProvisionSuperseded: "connection.wifiOnboardingSuperseded",
  wifiModuleError: "connection.wifiOnboardingModuleError",
  softApJoinFailed: "connection.wifiOnboardingSoftApJoinFailed",
  wlanAccessDenied: "connection.wifiOnboardingWlanAccessDenied",
  broadcastReplyBlocked: "connection.wifiOnboardingBroadcastReplyBlocked",
  deviceNetworkUnreachable: "connection.wifiOnboardingDeviceUnreachable",
  networkRestoreFailed: "connection.wifiOnboardingRestoreFailed",
  methodUnavailable: "connection.wifiOnboardingMethodUnavailable",
  operationBusy: "connection.wifiOnboardingBusy",
  timedOut: "connection.wifiOnboardingTimedOut",
  cancelFailed: "connection.wifiOnboardingCancelFailed",
  internal: "connection.wifiOnboardingFailed",
};
const unavailable: Record<WifiOnboardingUnavailableReasonCode, I18nKey> = {
  bluetoothAdapterUnavailable: "connection.wifiCapabilityBluetoothUnavailable",
  wifiAdapterUnavailable: "connection.wifiCapabilityWifiUnavailable",
  networkManagerUnavailable: "connection.wifiCapabilityNetworkManagerUnavailable",
  softApRouteConflict: "connection.wifiCapabilityRouteConflict",
  platformUnsupported: "connection.wifiCapabilityPlatformUnsupported",
};
const signalLabels = {
  unknown: "connection.signalUnknown", weak: "connection.signalWeak",
  medium: "connection.signalMedium", strong: "connection.signalStrong",
} as const;
const signalColors: Record<SignalLevel, string> = {
  unknown: "bg-muted-foreground", weak: "bg-destructive", medium: "bg-warning", strong: "bg-success",
};
const deviceIcons: Record<DeviceType, AppIconName> = {
  cpr: "cpr-device", infusionPump: "infusion-pump", injectionPump: "injection-pump", unknown: "device",
};

export type PairingTarget =
  | { transport: "bluetooth"; device: BleDevice }
  | { transport: "lan"; device: LanWifiDevice }
  | { transport: "softap"; device: WifiOnboardingSoftApDevice };

export function trustedLanTarget(device: TrustedWifiDevice): PairingTarget | null {
  if (device.profileId === null) return null;
  return {
    transport: "lan", device: {
      ...device, profileId: device.profileId, model: device.advertisedName, firmware: "",
    }
  };
}

// Android 宿主无法使用蓝牙，也不能切换手机 Wi-Fi，两种新设备配网方式都不可用。
const android = platform.os === "android";

/** 页面管理配对草稿和提示，配网控制器负责推进和取消当前操作。 */
export function ConnectionFlow(props: {
  workspace: Workspace;
  preferences: Preferences;
  capabilities: HostLinkCapabilities | null;
  initial: PairingTarget | null;
  onClose: () => void;
  forget: (id: string, name: string) => void;
}) {
  const workspace = props.workspace;
  const { locale, t } = props.preferences;
  const controller = new WifiOnboardingController(wifiOnboardingClient, allocateWifiOnboardingGeneration);
  const onboarding = signal(controller.snapshot());
  cleanup(controller.subscribe(value => onboarding.set(value)));
  cleanup(() => { void controller.cancel(); });
  const pending = signal<PairingTarget | null>(null);
  const alias = signal("");
  const pin = signal("");
  const remember = signal(false);
  const submitBusy = signal(false);
  const lanDevices = signal<LanWifiDevice[]>([]);
  const lanBusy = signal(false);
  const lanScanned = signal(false);
  const lanError = signal("");
  const kind = workspace.selectedKind;
  const wifiMethod = computed(() => onboarding().method);
  const phase = computed(() => onboarding().phase);
  const recovering = () => phase() === "waitingForNetworkRestore";
  const canCancelOnboarding = () => phase() === "provisioning" || phase() === "waitingForDeviceNetwork" || phase() === "connectingTelemetry";
  const busy = () => workspace.isConnecting() || submitBusy() || canCancelOnboarding() ||
    phase() === "preparing" || phase() === "cancelling";
  const wifiOwnsWork = () => busy() || recovering() || onboarding().isScanningSoftAp;
  const wifi = () => kind() === "wifi";
  const softAp = () => wifi() && wifiMethod() === "softap";
  const btAvailable = () => bluetoothKindAvailable(props.capabilities);
  const methodAvailability = () => onboarding().capabilities?.methods[wifiMethod()] ?? null;
  const methodReason = (method: WifiOnboardingMethod) => {
    const code = onboarding().capabilities?.methods[method].reasonCode;
    return code ? t(unavailable[code]) : "";
  };
  const interfaceNotice = () => {
    const code = onboarding().error?.code;
    if (code === "interfaceUnavailable" || code === "methodUnavailable") return t(errors[code]);
    return workspace.connectionError() === t("error.bluetoothUnavailable") && kind() === "bluetooth"
      ? t("connection.wifiCapabilityBluetoothUnavailable") : "";
  };
  const errorText = () => {
    const error = onboarding().error;
    const connectionError = workspace.connectionError();
    return (kind() === "bluetooth" && connectionError === t("error.bluetoothUnavailable") ? "" : connectionError)
      || (error && error.code !== "interfaceUnavailable" && error.code !== "methodUnavailable" ? t(errors[error.code]) : "");
  };
  const aliasRequired = () => {
    const target = pending();
    return pairingDialogRequiresAlias(kind(), target?.transport === "bluetooth" ? target.device : null, target?.transport === "lan");
  };
  const canSubmit = () => !wifiOwnsWork() && (!aliasRequired() || !!alias().trim()) &&
    (pending()?.transport !== "softap" || !!workspace.currentWifiNetwork()?.ssid);

  let prepared = false;
  let previousScan: string | null = null;
  effect(() => {
    // 探测可能在用户选择设备后返回，保持配对中的连接方式。
    if (props.initial || pending() || busy()) return;
    const fallback = fallbackConnectionKind(kind(), props.capabilities);
    if (fallback) workspace.changeConnectionKind(fallback);
  });
  effect(() => {
    if (wifi() && !prepared) {
      prepared = true;
      void controller.prepare();
    }
  });
  effect(() => {
    const list = autoScannedList(kind(), wifiMethod());
    const key = list ? `${kind()}:${wifiMethod()}` : null;
    if (key === previousScan || pending() || busy() || workspace.isRefreshing() || props.capabilities === null || !btAvailable()) return;
    previousScan = key;
    if (key) void workspace.refresh();
  });

  function pair(target: PairingTarget) {
    pending.set(target);
    const name = target.transport === "softap" ? target.device.ssid : target.device.advertisedName;
    alias.set(defaultDeviceAlias(name, locale(),
      target.transport === "softap" ? null : target.device.alias,
      target.transport === "lan" ? target.device.profileId : undefined));
    pin.set("");
    // 每次配对都由用户主动选择是否保存这条连接的凭据。
    remember.set(false);
  }

  async function pickBle(device: BleDevice) {
    if (!requiresPairingDialog(kind(), device)) {
      const result = await workspace.connectBluetooth(device, defaultDeviceAlias(device.advertisedName, locale(), device.alias), undefined, true);
      if (result === "connected") props.onClose();
      if (result !== "pairing-required") return;
    }
    workspace.resetConnectionFeedback();
    pair({ transport: "bluetooth", device });
  }

  async function pickLan(device: LanWifiDevice) {
    if (lanBusy()) return;
    workspace.resetConnectionFeedback();
    const saved = workspace.trustedWifiDevices().find(item => item.deviceId === device.deviceId);
    if (device.trusted && saved) {
      const result = await workspace.connectTrustedWifi(saved);
      if (result === "connected") props.onClose();
      if (result !== "pairing-required") return;
    }
    pair({ transport: "lan", device });
  }

  async function scanLan() {
    if (lanBusy()) return;
    lanBusy.set(true);
    lanError.set("");
    try {
      lanDevices.set(await scanLanWifiDevices());
      lanScanned.set(true);
    } catch (error) {
      lanDevices.set([]);
      void recordUiErrorDiagnosticEvent("wifiScan", error);
      lanError.set(userFacingErrorText(locale(), error, "wifiScan"));
    } finally {
      lanBusy.set(false);
    }
  }

  const connectTelemetry: WifiOnboardingTelemetryConnector = async (endpoint, result, cancelled) => {
    if (!await workspace.connectOnboardedWifi(endpoint, result, cancelled,
      alias().trim() || result.advertisedName, pin(), remember())) throw new Error("Telemetry connection failed");
  };

  async function restore() {
    await controller.restoreNetwork(connectTelemetry);
    // 恢复电脑网络成功时，设备配网也可能失败；保留弹窗显示失败原因。
    if (controller.snapshot().phase === "connected") props.onClose();
  }
  // 设备已提交配网时，先让电脑回到原网络，再继续建立设备连接。
  effect(() => {
    if (!recovering()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async () => {
      await restore();
      if (!disposed && controller.snapshot().phase === "waitingForNetworkRestore") {
        timer = setTimeout(() => void attempt(), 2000);
      }
    };
    void attempt();
    return () => { disposed = true; clearTimeout(timer); };
  });

  function closePairing() {
    pending.set(null);
    pin.set("");
    alias.set("");
    remember.set(false);
    workspace.resetConnectionFeedback();
  }

  async function submit() {
    const target = pending();
    if (!target || !canSubmit()) return;
    submitBusy.set(true);
    try {
      let connected = false;
      const name = alias().trim();
      if (target.transport === "lan") {
        connected = await workspace.connectLanWifi(target.device, name, pin(), remember());
      } else if (target.transport === "softap") {
        await controller.start({
          method: "softap", softApSsid: target.device.ssid, pairingPin: pin(),
        }, connectTelemetry);
        // 设备提交配网后可能还在等待电脑恢复网络，此时保留 PIN、别名和恢复界面。
        connected = controller.snapshot().phase === "connected";
      } else if (wifi()) {
        await controller.startBle(target.device,
          () => workspace.connectWifiDevice(target.device, name, pin()),
          connectTelemetry, disconnectBleDevice);
        connected = controller.snapshot().phase === "connected";
      } else {
        connected = await workspace.connectBluetooth(target.device, name, pin(), remember()) === "connected";
      }
      if (connected) { closePairing(); props.onClose(); }
    } finally {
      submitBusy.set(false);
    }
  }

  async function close() {
    if (onboarding().phase !== "idle" && !await controller.cancel()) return;
    closePairing();
    props.onClose();
  }

  async function cancelOnboarding() {
    if (!canCancelOnboarding() || !await controller.cancel()) return;
    closePairing();
    await controller.prepare();
  }

  async function changeWifiMethod(value: WifiOnboardingMethod) {
    workspace.resetConnectionFeedback();
    if (wifiMethod() === value && phase() === "failed") await controller.retry();
    else await controller.selectMethod(value);
  }

  const transports = (): Option<ConnectionKind>[] => [
    { id: "bluetooth", label: t("status.bluetooth"), icon: "bluetooth", disabled: wifiOwnsWork() || !btAvailable(),
      hint: btAvailable() ? undefined : t("connection.wifiCapabilityBluetoothUnavailable") },
    { id: "wifi", label: "Wi-Fi", icon: "wifi", disabled: wifiOwnsWork() },
    // 手机没有串口。
    ...mobile ? [] : [{ id: "serial" as const, label: t("serial.label"), disabled: wifiOwnsWork() }],
  ];
  const methods = (): Option<WifiOnboardingMethod>[] => (["softap", "ble"] as const).map(method => ({
    id: method,
    label: t(method === "softap" ? "connection.wifiProvisionSoftAp" : "connection.wifiProvisionBle"),
    hint: methodReason(method),
    disabled: wifiOwnsWork() || onboarding().capabilities?.methods[method].available === false,
  }));
  const scanBusy = () => softAp() ? onboarding().isScanningSoftAp : workspace.isRefreshing();
  const emptyDeviceList = () => (softAp() ? onboarding().softApDevices : workspace.bluetoothDevices()).length === 0;
  const progressText = () => {
    if (kind() === "serial") return t("serial.connecting");
    if (!wifi()) return t("connection.bluetoothProgress");
    if (pending()?.transport === "lan" || (!pending() && workspace.isConnecting())) return t("connection.wifiProgress");
    if (phase() === "waitingForNetworkRestore") return t("connection.wifiOnboardingWaitingForRestore");
    if (phase() === "cancelling") return t("connection.wifiOnboardingCancelling");
    if (phase() === "connectingTelemetry") return t("connection.wifiOnboardingConnecting");
    if (phase() === "preparing") return t("connection.wifiOnboardingPreparing");
    if (phase() === "waitingForDeviceNetwork") return t("connection.wifiOnboardingWaitingForNetwork");
    return t(softAp() ? "connection.wifiSoftApProgress" : "connection.wifiPairingProgress");
  };
  const pairingTitle = () => t(pending()?.transport === "lan" ? "connection.wifiLanPairingTitle" :
    softAp() ? "connection.wifiSoftApTitle" : wifi() ? "connection.wifiPairingTitle" : "connection.bluetoothPairingTitle");
  const pairingIdentity = (target: PairingTarget) => target.transport === "softap" ? target.device.ssid :
    target.transport === "lan" ? target.device.alias ?? identifyDevice(target.device.advertisedName, locale(), target.device.profileId).displayName :
      target.device.alias ?? target.device.advertisedName;
  const cancelAction = () => <Action label={t("connection.cancel")} variant="quiet" onPress={() => void cancelOnboarding()} />;

  if (props.initial) pair(props.initial);

  return <>
    <Modal title={t("overview.addDevice")} open width={768} onClose={() => void close()} locked={wifiOwnsWork()}
      actions={<Action label={t("connection.close")} icon="close" iconOnly variant="quiet"
        disabled={wifiOwnsWork()} onPress={() => void close()} />}>
      <Segments fill label={t("connection.kind")} items={transports()} value={kind()} onChange={workspace.changeConnectionKind} />
      <Notice message={interfaceNotice()} tone="warning" />
      <Notice message={errorText()} tone="destructive" />
      <If when={recovering()}>
        <WifiInfo warning
          title={t(onboarding().pendingResult ? "connection.wifiNetworkRestoreRequired" : "connection.wifiNetworkRecovering")}
          detail={t(onboarding().pendingResult ? "connection.wifiNetworkRestoreRequiredDescription" : "connection.wifiNetworkRecoveringDescription")}
          actions={<Action label={t("connection.wifiNetworkRestoreRetry")} onPress={() => void restore()} />} />
      </If>
      <If when={busy() && !pending()}>
        <View class="flex-row items-center gap-3">
          <View class="min-w-0 flex-1"><ProgressBar label={progressText()} /></View>
          <If when={canCancelOnboarding()}>{cancelAction()}</If>
        </View>
      </If>
      <Scroll class="min-h-0 shrink" style={mobile ? undefined : { maxHeight: 520 }}>
        <View class="gap-5">
          <If when={kind() === "serial"}>
            <SerialForm preferences={props.preferences} workspace={workspace} onConnected={props.onClose} />
          </If>
          <If when={wifi()}>
            <If when={hostWifiAdapterMissing(props.capabilities)}>
              <WifiInfo warning title={t("connection.hostWifiAdapterUnavailable")} detail={t("connection.hostWifiAdapterUnavailableDescription")} />
            </If>
            <Section plain title={t("connection.wifiLanTitle")}
              actions={<Action label={t(lanBusy() ? "connection.scanning" : "connection.scan")} icon="search" busy={lanBusy()}
                disabled={wifiOwnsWork()} onPress={() => void scanLan()} />}>
              <Copy text={t("connection.wifiLanDescription")} small />
              <Notice message={lanError()} tone="destructive" />
              <Notice tone="warning" message={lanScanned() && !lanBusy() && !lanError() && lanDevices().length === 0 ? t("connection.wifiLanEmpty") : ""} />
              <If when={lanDevices().length > 0}>
                <View class={`grid ${mobile ? "grid-cols-1" : "grid-cols-2"} gap-2`}>
                  <Each of={lanDevices()} key={device => device.deviceId}>{device =>
                    <DeviceChoice icon="wifi"
                      name={identifyDevice(device().advertisedName, locale(), device().profileId).displayName}
                      detail={device().productNumber ?? device().model}
                      trusted={device().trusted} t={t} disabled={wifiOwnsWork() || lanBusy()} onPress={() => void pickLan(device())} />}
                  </Each>
                </View>
              </If>
            </Section>
            <If when={android}>
              <WifiInfo warning title={t("connection.wifiProvisionNewDevice")} detail={t("mobile.androidProvisionUnavailable")} />
            </If>
            <If when={!android}>
            <View class="gap-2">
              <View class="flex-row items-center gap-2">
                <View class="h-px flex-1 bg-border" />
                <Text class="text-xs font-semibold text-muted-foreground" role="header">{t("connection.wifiProvisionNewDevice")}</Text>
                <View class="h-px flex-1 bg-border" />
              </View>
              <Segments cards fill label={t("connection.provisionMethod")} items={methods()} value={wifiMethod()} onChange={value => void changeWifiMethod(value)} />
              <If when={phase() === "failed" && onboarding().error?.retryable && !recovering()}>
                <Action label={t("connection.refresh")} icon="refresh" onPress={() => void controller.retry()} />
              </If>
            </View>
            <WifiInfo title={t("connection.currentWifi")} detail={workspace.isWifiNetworkLoading()
              ? t("connection.currentWifiDetecting") : workspace.currentWifiNetwork()?.ssid ?? t("connection.currentWifiUnavailable")} />
            </If>
          </If>
          <If when={kind() !== "serial" && !(android && wifi())}>
            <Section plain title={t("connection.selectDevice")} actions={<Action
              label={t(scanBusy() ? "connection.scanning" : "connection.scan")} icon="search" busy={scanBusy()}
              disabled={wifiOwnsWork() || (wifi() && methodAvailability()?.available === false) || (!softAp() && !btAvailable())}
              onPress={() => void (softAp() ? controller.scanSoftAp() : workspace.refresh())} />}>
              <If when={!emptyDeviceList()} else={
                <EmptyState class="min-h-48 rounded-(--radius-card) bg-surface-muted" icon={wifi() ? "wifi" : "bluetooth"} busy={scanBusy()}
                  title={t(scanBusy() ? "connection.scanningTitle" : "connection.emptyTitle")}
                  description={t(scanBusy() ? "connection.scanningHint" : "connection.emptyHint")} />
              }>
                <View class={`grid ${mobile ? "grid-cols-1" : "grid-cols-2"} gap-2`}>
                  <If when={softAp()} else={
                    <Each of={workspace.bluetoothDevices()} key={device => device.peripheralId}>{device => {
                      const presentation = computed(() => identifyDevice(device().advertisedName, locale()));
                      return <DeviceChoice icon={deviceIcons[presentation().type]} name={device().alias ?? presentation().displayName}
                        detail={device().advertisedName} trusted={device().trusted} signal={rssiSignal(device().rssi)} t={t}
                        disabled={wifiOwnsWork() || (wifi() && methodAvailability()?.available === false)}
                        forget={device().trusted ? () => props.forget(device().peripheralId, device().alias ?? device().advertisedName) : undefined}
                        onPress={() => void pickBle(device())} />;
                    }}</Each>
                  }>
                    <Each of={onboarding().softApDevices} key={device => device.id}>{device => {
                      const presentation = computed(() => identifyDevice(device().ssid, locale()));
                      return <DeviceChoice icon={deviceIcons[presentation().type]} name={presentation().displayName} detail={device().ssid}
                        signal={rssiSignal(device().rssi)} t={t} disabled={wifiOwnsWork() || methodAvailability()?.available === false}
                        onPress={() => {
                          workspace.resetConnectionFeedback();
                          pair({ transport: "softap", device: device() });
                        }} />;
                    }}</Each>
                  </If>
                </View>
              </If>
            </Section>
          </If>
        </View>
      </Scroll>
    </Modal>
    <If when={recovering() ? null : pending()}>{target => (
      <Modal title={pairingTitle()} width={448} open locked={wifiOwnsWork()} onClose={closePairing}>
        <Text class="text-sm font-semibold text-muted-foreground" style={{ numberOfLines: 1 }}>{pairingIdentity(target())}</Text>
        <Notice message={interfaceNotice()} tone="warning" />
        <Notice message={errorText()} tone="destructive" />
        <If when={busy()}><ProgressBar label={progressText()} /></If>
        <If when={aliasRequired()}>
          <Field label={t("connection.deviceAlias")} value={alias()} onChange={alias.set} maxLength={64}
            onSubmit={() => void submit()} autoFocus disabled={wifiOwnsWork()} />
        </If>
        <Field label={t("connection.bluetoothPairingPin")} value={pin()} onChange={value => pin.set(value.replace(/\D/g, "").slice(0, 6))}
          onSubmit={() => void submit()} masked numeric maxLength={6} autoComplete="one-time-code"
          autoFocus={!aliasRequired()} disabled={wifiOwnsWork()} />
        <CheckOption label={t("connection.trustDevice")} hint={t("connection.trustDeviceHint")}
          checked={remember()} onChange={remember.set} disabled={wifiOwnsWork()} />
        <View class="flex-row justify-end gap-2">
          <Action label={t("connection.cancel")} variant="quiet" disabled={wifiOwnsWork() && !canCancelOnboarding()}
            onPress={() => { if (canCancelOnboarding()) void cancelOnboarding(); else closePairing(); }} />
          <Action label={t(softAp() && target().transport === "softap" ? "connection.wifiSoftApConnect" :
            wifi() ? "connection.wifiPairConnect" : "connection.bluetoothPairConnect")}
            variant="primary" disabled={!canSubmit()} onPress={() => void submit()} />
        </View>
      </Modal>
    )}</If>
  </>;
}

function WifiInfo(props: { title: string; detail: string; warning?: boolean; actions?: JSX.Element }) {
  return <View class={`flex-row shrink-0 items-center gap-3 rounded-(--radius-card) border p-3 ${props.warning
    ? "border-warning-border bg-warning-surface" : "border-primary/25 bg-primary/5"}`}
    role={props.warning ? "alert" : undefined}>
    <View class={`size-10 shrink-0 items-center justify-center rounded-(--radius) ${props.warning ? "bg-warning/10" : "bg-primary/10"}`}>
      <AppIcon name="wifi" tone={props.warning ? "warning" : "primary"} />
    </View>
    <View class="min-w-0 flex-1 gap-1">
      <Text class={props.warning ? "text-sm font-semibold text-foreground" : "text-xs font-semibold text-muted-foreground"}>{props.title}</Text>
      <Text class={props.warning ? "text-xs text-muted-foreground" : "text-base font-semibold text-foreground"}>{props.detail}</Text>
    </View>
    {props.actions}
  </View>;
}

function DeviceChoice(props: {
  icon: AppIconName; name: string; detail: string; trusted?: boolean; disabled: boolean; signal?: SignalLevel;
  t: Preferences["t"]; onPress: () => void; forget?: () => void;
}) {
  const strength = () => props.signal === "strong" ? 3 : props.signal === "medium" ? 2 : props.signal === "weak" ? 1 : 0;
  const signalLabel = () => props.signal ? props.t(signalLabels[props.signal]) : undefined;
  const label = () => [props.t("connection.connect"), props.name, props.detail,
    props.trusted ? props.t("connection.trusted") : null, signalLabel()].filter(Boolean).join(" · ");
  return <View class="flex-row min-w-0 items-center gap-1 rounded-(--radius-card) border border-border bg-card p-2 hover:border-primary/40">
    <Button class="min-w-0 flex-1 flex-row items-center gap-3 rounded-(--radius) border border-transparent p-1 focus-visible:border-ring active:opacity-75 disabled:opacity-45"
      disabled={props.disabled} accessibilityLabel={label()} onPress={props.onPress}>
      <View class="size-11 shrink-0 items-center justify-center rounded-(--radius-card) bg-primary/10">
        <AppIcon name={props.icon} tone="primary" />
      </View>
      <View class="min-w-0 flex-1 gap-1">
        <View class="min-w-0 flex-row items-center gap-2">
          <Text class="min-w-0 shrink text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>{props.name}</Text>
          <If when={props.trusted}><Badge label={props.t("connection.trusted")} tone="success" /></If>
        </View>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>{props.detail}</Text>
      </View>
      <If when={props.signal}>{level => (
        <View class="flex-row shrink-0 items-end gap-0.5" accessible={false}
          tooltip={<Tooltip class="rounded-(--radius) border border-border bg-popover px-2 py-1">
            <Text class="text-xs text-popover-foreground">{signalLabel()}</Text>
          </Tooltip>}>
          <Each of={[6, 10, 14]}>{(height, index) => <View
            class={`w-1 rounded-sm ${signalColors[level()]} ${index() < strength() ? "" : "opacity-20"}`}
            style={{ height: height() }} />}</Each>
        </View>
      )}</If>
    </Button>
    <If when={props.forget}>{forget => <Action label={props.t("device.forget")} icon="trash" iconOnly variant="danger" disabled={props.disabled} onPress={() => forget()()} />}</If>
  </View>;
}

function SerialForm(props: { preferences: Preferences; workspace: Workspace; onConnected: () => void }) {
  const { t, locale } = props.preferences;
  const ports = signal<string[]>([]);
  const port = signal("");
  const profile = signal("2");
  const pin = signal("");
  const loading = signal(false);
  const error = signal("");
  const busy = props.workspace.isConnecting;
  async function refresh() {
    if (loading()) return;
    loading.set(true);
    error.set("");
    try {
      const found = await serialPorts();
      ports.set(found);
      port.update(value => found.includes(value) ? value : found[0] ?? "");
    } catch (cause) {
      error.set(userFacingErrorText(locale(), cause, "general"));
    } finally {
      loading.set(false);
    }
  }
  async function connect() {
    if (busy() || loading() || !port()) return;
    if (await props.workspace.connectSerialDevice({ portName: port(), profileId: Number(profile()), pairingPin: pin() })) {
      pin.set("");
      props.onConnected();
    }
  }
  void refresh();
  return <View class="gap-4">
    <View class="grid grid-cols-[minmax(0,1.2fr)_minmax(7rem,0.7fr)_minmax(0,1fr)_auto] items-end gap-3">
      <Choice label={t("serial.port")} placeholder={t("serial.noPorts")} value={port()} onChange={port.set}
        items={ports().map(value => ({ value, title: value.replace(/^\/dev\/cu\./, "") }))} disabled={busy()} onOpen={() => void refresh()} />
      <Choice label={t("serial.deviceType")} value={profile()} onChange={profile.set} disabled={busy()}
        items={[{ value: "2", title: t("serial.infusion") }, { value: "3", title: t("serial.injection") }]} />
      <Field label={t("serial.password")} value={pin()} onChange={pin.set} onSubmit={() => void connect()} masked numeric disabled={busy()} />
      <Action label={t("serial.connect")} variant="primary" disabled={busy() || loading() || !port()} onPress={() => void connect()} />
    </View>
    <Notice message={error()} tone="destructive" />
  </View>;
}
