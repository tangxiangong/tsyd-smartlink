import { Keyboard, List, Scroll, Text, View, cleanup, computed, effect, platform, signal, type JSX } from "nsh";
import { InputAccessoryView } from "nsh/mobile";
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
  wifiOnboardingClient, type MobileWifiOnboardingInput, type MobileWifiSystemProtocol, type WifiOnboardingErrorCode, type WifiOnboardingMethod,
  type WifiOnboardingSoftApDevice, type WifiOnboardingUnavailableReasonCode,
} from "./lib/wifi-onboarding-client";
import {
  allocateWifiOnboardingGeneration, WifiOnboardingController, type WifiOnboardingTelemetryConnector,
} from "./lib/wifi-onboarding-controller";
import type { I18nKey } from "./lib/i18n";
import { Action, Badge, CheckOption, Choice, Copy, EmptyState, Field, Modal, Notice, ProgressBar, Section, Segments, Tap, TooltipLabel, mobile, type Option } from "./ui/controls";
import { AppIcon, type AppIconName } from "./ui/AppIcon";
import { continuousCornerStyle } from "./ui/appearance";
import { ChoiceRow, FormActionRow, FormHeader, FormInput, FormSection, FormSwitch, ListRow, ValueRow, groupClass } from "./ui/mobile-form";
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
  unknown: "bg-muted-foreground", weak: "bg-warning", medium: "bg-primary", strong: "bg-success",
};
const deviceIcons: Record<DeviceType, AppIconName> = {
  cpr: "cpr-device", infusionPump: "infusion-pump", injectionPump: "injection-pump", unknown: "device",
};

/** 与配网控制器判断“已保存密码失效”的错误码保持一致；关联失败可能来自频段或信号，不视为密码错误。 */
function isPasswordFailure(code: WifiOnboardingErrorCode | undefined, field: string | null | undefined): boolean {
  if (field === "targetPassword") return true;
  return code === "wifiAuthenticationFailed" || code === "wifiCredentialsRejected";
}

/** 已保存的密码在本机不可读（被系统清除或钥匙串不可用），需要重新输入。 */
function isSavedPasswordUnavailable(code: WifiOnboardingErrorCode | undefined, field: string | null | undefined): boolean {
  return code === "hostWifiCredentialsUnavailable" && field !== "targetSsid";
}

export type PairingTarget =
  | { transport: "bluetooth"; device: BleDevice }
  | { transport: "lan"; device: LanWifiDevice }
  | { transport: "softap"; device: WifiOnboardingSoftApDevice | null };

export function trustedLanTarget(device: TrustedWifiDevice): PairingTarget | null {
  if (device.profileId === null) return null;
  return {
    transport: "lan", device: {
      ...device, profileId: device.profileId, model: device.advertisedName, firmware: "",
    }
  };
}

export type ConnectionFlowProps = {
  workspace: Workspace;
  preferences: Preferences;
  capabilities: HostLinkCapabilities | null;
  initial: PairingTarget | null;
  onClose: () => void;
  forget: (id: string, name: string) => void;
};

/** 配对草稿和提示在这里管理，配网控制器负责推进和取消当前操作；桌面与手机只决定呈现方式。 */
export function createConnectionFlow(props: ConnectionFlowProps) {
  const workspace = props.workspace;
  const { locale, t } = props.preferences;
  const controller = new WifiOnboardingController(wifiOnboardingClient, allocateWifiOnboardingGeneration);
  const onboarding = signal(controller.snapshot());
  cleanup(controller.subscribe(value => onboarding.set(value)));
  cleanup(() => { void controller.cancel(); });
  const pending = signal<PairingTarget | null>(null);
  const alias = signal("");
  const pin = signal("");
  const wifiPassword = signal<{ ssid: string; value: string } | null>(null);
  // 移动端已保存 Wi-Fi 密码：是否已保存由配网控制器的 capabilities 维护（成功回执、忘记、失效都会更新），
  // 这里只保存“改为手动输入”的草稿状态，以及已保存密码失效后回退到输入态的提示。
  const editingWifiPasswordForSsid = signal<string | null>(null);
  const savedPasswordRejected = signal(false);
  const forgettingPassword = signal(false);
  const forgetPasswordError = signal("");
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
  const prefixSoftApJoin = () => softAp() && onboarding().capabilities?.prefixSoftApJoinAvailable === true;
  const prefixTarget = () => {
    const target = pending();
    return target?.transport === "softap" && target.device === null;
  };
  const btAvailable = () => bluetoothKindAvailable(props.capabilities);
  const methodAvailability = () => onboarding().capabilities?.methods[wifiMethod()] ?? null;
  const methodReason = (method: WifiOnboardingMethod) => {
    const code = onboarding().capabilities?.methods[method].reasonCode;
    return code ? t(unavailable[code]) : "";
  };
  const interfaceNotice = () => {
    const { error, capabilities } = onboarding();
    const code = error?.code;
    const method = mobileProvisioning();
    if (method?.kind === "system" && (code === "methodUnavailable" || (capabilities && !systemProvisioningAvailable(method.protocol)))) {
      return t("connection.wifiOnboardingSystemUnavailable");
    }
    if (code === "interfaceUnavailable" || code === "methodUnavailable") return t(errors[code]);
    return workspace.connectionError() === t("error.bluetoothUnavailable") && kind() === "bluetooth"
      ? t("connection.wifiCapabilityBluetoothUnavailable") : "";
  };
  const mobileWifiCredentialMessage = () => t(workspace.currentWifiNetwork()
    ? "connection.wifiOnboardingMobileCredentialsUnavailable" : "connection.wifiOnboardingMobileNetworkRequired");
  const errorText = () => {
    if (forgetPasswordError()) return forgetPasswordError();
    const error = onboarding().error;
    const connectionError = workspace.connectionError();
    if (mobile && savedPasswordRejected()) {
      if (isSavedPasswordUnavailable(error?.code, error?.field)) return t("connection.savedWifiPasswordUnavailable");
      if (isPasswordFailure(error?.code, error?.field)) return t("connection.savedWifiPasswordRejected");
    }
    if (mobile && error?.code === "hostWifiCredentialsUnavailable") {
      if (error.field === "targetSsid") return t("connection.wifiOnboardingMobileNetworkChanged");
      return connectionError || mobileWifiCredentialMessage();
    }
    return (kind() === "bluetooth" && connectionError === t("error.bluetoothUnavailable") ? "" : connectionError)
      || (error && error.code !== "interfaceUnavailable" && error.code !== "methodUnavailable" ? t(errors[error.code]) : "");
  };
  const aliasRequired = () => {
    const target = pending();
    return pairingDialogRequiresAlias(kind(), target?.transport === "bluetooth" ? target.device : null, target?.transport === "lan");
  };
  const provisioning = () => {
    const target = pending();
    return target?.transport === "softap" || (wifi() && target?.transport === "bluetooth");
  };
  const mobileProvisioning = () => {
    const target = pending();
    if (!mobile || !wifi() || !target || target.transport === "lan") return null;
    return target.device?.mobileWifiProvisioning ?? null;
  };
  const systemProvisioningAvailable = (protocol: MobileWifiSystemProtocol) =>
    onboarding().capabilities?.systemProvisioningProtocols?.includes(protocol) ?? false;
  const pairingWifiNetwork = () => {
    const target = pending();
    const network = workspace.currentWifiNetwork();
    return target?.transport === "softap" && target.device && network?.ssid === target.device.ssid ? null : network;
  };
  const passwordSsid = () => {
    const network = pairingWifiNetwork();
    return (mobileProvisioning()?.kind === "credentials" || prefixTarget()) && network && !network.canShareCredentials
      ? network.ssid : null;
  };
  const hasSavedWifiPassword = () => {
    const ssid = passwordSsid();
    const caps = onboarding().capabilities;
    return !!ssid && caps?.currentWifiPasswordSaved === true && caps.currentWifiSsid === ssid;
  };
  const usingSavedWifiPassword = () => {
    const ssid = passwordSsid();
    return !!ssid && hasSavedWifiPassword() && editingWifiPasswordForSsid() !== ssid;
  };
  const passwordError = () => {
    const error = onboarding().error;
    return savedPasswordRejected() || isPasswordFailure(error?.code, error?.field);
  };
  const mobileInput = (): MobileWifiOnboardingInput | undefined => {
    const method = mobileProvisioning();
    if (method?.kind === "system") return method;
    const ssid = passwordSsid();
    if (!ssid) return undefined;
    if (usingSavedWifiPassword()) {
      return { kind: "savedPassword", expectedSsid: ssid };
    }
    const draft = wifiPassword();
    const password = draft?.ssid === ssid ? draft.value : "";
    if (password || pairingWifiNetwork()?.passwordRequired === undefined) {
      return { kind: "password", expectedSsid: ssid, password };
    }
  };
  const canSubmit = () => {
    if (wifiOwnsWork() || forgettingPassword()) return false;
    if (prefixTarget() ? pin().length !== 6 : aliasRequired() && !alias().trim()) return false;
    if (mobile && provisioning()) {
      const method = mobileProvisioning();
      if (method?.kind === "system") return systemProvisioningAvailable(method.protocol);
      return !workspace.isWifiNetworkLoading() &&
        (!!pairingWifiNetwork()?.canShareCredentials || !!mobileInput());
    }
    return pending()?.transport !== "softap" || !!workspace.currentWifiNetwork()?.ssid;
  };

  // 再次进入添加设备页时，当前连接可能已经改变。
  if (mobile && wifi() && !workspace.isWifiNetworkLoading()) void workspace.refreshCurrentWifiNetwork();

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
  // 首次探测后，默认方式不可用而另一种可用时直接选中可用的那种。
  let methodChecked = false;
  effect(() => {
    const capabilities = onboarding().capabilities;
    if (methodChecked || !capabilities || pending() || phase() !== "waitingForUserInput") return;
    methodChecked = true;
    const other: WifiOnboardingMethod = wifiMethod() === "softap" ? "ble" : "softap";
    if (!capabilities.methods[wifiMethod()].available && capabilities.methods[other].available) {
      void controller.selectMethod(other);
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
    wifiPassword.set(null);
    editingWifiPasswordForSsid.set(null);
    savedPasswordRejected.set(false);
    forgetPasswordError.set("");
    pending.set(target);
    const name = target.transport === "softap" ? target.device?.ssid : target.device.advertisedName;
    alias.set(name === undefined ? "" : defaultDeviceAlias(name, locale(),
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

  async function forgetSavedWifiPassword(ssid: string) {
    if (forgettingPassword() || wifiOwnsWork()) return;
    forgettingPassword.set(true);
    forgetPasswordError.set("");
    try {
      // 控制器删除本机加密保存的密码，并把当前网络的 currentWifiPasswordSaved 置为 false。
      await controller.forgetSavedPassword(ssid);
      editingWifiPasswordForSsid.set(ssid);
      wifiPassword.set({ ssid, value: "" });
      savedPasswordRejected.set(false);
    } catch (error) {
      void recordUiErrorDiagnosticEvent("general", error);
      forgetPasswordError.set(t("connection.forgetSavedWifiPasswordFailed"));
    } finally {
      forgettingPassword.set(false);
    }
  }

  const connectTelemetry: WifiOnboardingTelemetryConnector = async (endpoint, result, cancelled) => {
    const defaultAlias = prefixTarget() ? defaultDeviceAlias(result.advertisedName, locale()) : result.advertisedName;
    if (!await workspace.connectOnboardedWifi(endpoint, result, cancelled,
      alias().trim() || defaultAlias, pin(), remember())) throw new Error("Telemetry connection failed");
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

  const updatePin = (value: string) => pin.set(value.replace(/\D/g, "").slice(0, 6));

  function closePairing() {
    pending.set(null);
    pin.set("");
    wifiPassword.set(null);
    editingWifiPasswordForSsid.set(null);
    savedPasswordRejected.set(false);
    forgetPasswordError.set("");
    alias.set("");
    remember.set(false);
    workspace.resetConnectionFeedback();
  }

  async function submit() {
    const target = pending();
    if (!target || !canSubmit()) return;
    const input = mobileInput();
    const submittedSavedPassword = input?.kind === "savedPassword";
    savedPasswordRejected.set(false);
    forgetPasswordError.set("");
    submitBusy.set(true);
    try {
      let connected = false;
      const name = alias().trim();
      if (target.transport === "lan") {
        connected = await workspace.connectLanWifi(target.device, name, pin(), remember());
      } else if (target.transport === "softap") {
        await controller.start({
          method: "softap", pairingPin: pin(),
          ...(target.device ? { softApSsid: target.device.ssid } : {}),
        }, connectTelemetry, input);
        // 设备提交配网后可能还在等待电脑恢复网络，此时保留 PIN、别名和恢复界面。
        connected = controller.snapshot().phase === "connected";
      } else if (wifi()) {
        await controller.startBle(target.device,
          () => workspace.connectWifiDevice(target.device, name, pin()),
          connectTelemetry, disconnectBleDevice, input);
        connected = controller.snapshot().phase === "connected";
      } else {
        connected = await workspace.connectBluetooth(target.device, name, pin(), remember()) === "connected";
      }
      if (connected) {
        closePairing();
        props.onClose();
      } else if (mobile) {
        const snapshotError = controller.snapshot().error;
        const savedPasswordFailed = submittedSavedPassword && (isPasswordFailure(snapshotError?.code, snapshotError?.field)
          || isSavedPasswordUnavailable(snapshotError?.code, snapshotError?.field));
        if (savedPasswordFailed) {
          // 控制器已清除失效的保存状态；这里切回空白的手动输入，并提示重新输入。
          const ssid = passwordSsid();
          if (ssid) {
            editingWifiPasswordForSsid.set(ssid);
            wifiPassword.set({ ssid, value: "" });
          }
          savedPasswordRejected.set(true);
        }
        if (snapshotError?.code === "hostWifiCredentialsUnavailable") {
          if (snapshotError.field === "targetSsid") {
            wifiPassword.set(null);
            editingWifiPasswordForSsid.set(null);
          }
          void workspace.refreshCurrentWifiNetwork();
        }
      }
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
  const retryable = () => phase() === "failed" && !!onboarding().error?.retryable && !recovering();
  const retryAction = () => <Action label={t("connection.refresh")} icon="refresh" variant={mobile ? "quiet" : "outline"} onPress={() => void controller.retry()} />;
  const currentWifiText = () => workspace.isWifiNetworkLoading()
    ? t("connection.currentWifiDetecting") : workspace.currentWifiNetwork()?.ssid ?? t("connection.currentWifiUnavailable");
  const mobileWifiNotice = () => {
    if (workspace.isWifiNetworkLoading() || workspace.currentWifiNetwork()) return "";
    return t("connection.wifiOnboardingMobileNetworkRequired");
  };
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
  const pairingIdentity = (target: PairingTarget) => target.transport === "softap" ? target.device?.ssid ?? t("connection.wifiSoftApSsid") :
    target.transport === "lan" ? target.device.alias ?? identifyDevice(target.device.advertisedName, locale(), target.device.profileId).displayName :
      target.device.alias ?? target.device.advertisedName;
  const cancelAction = () => <Action label={t("connection.cancel")} variant="quiet" onPress={() => void cancelOnboarding()} />;

  if (props.initial) pair(props.initial);

  const submitLabel = (target: PairingTarget) => t(softAp() && target.transport === "softap" ? "connection.wifiSoftApConnect" :
    wifi() ? "connection.wifiPairConnect" : "connection.bluetoothPairConnect");
  const scanAction = () => <Action label={t(scanBusy() ? "connection.scanning" : "connection.scan")} icon="search" busy={scanBusy()}
    accessibilityLabel={t(softAp() ? "connection.scanDeviceHotspots" : "connection.scanBluetoothDevices")}
    variant={mobile ? "quiet" : "outline"}
    disabled={wifiOwnsWork() || (wifi() && methodAvailability()?.available === false) || (!softAp() && !btAvailable())}
    onPress={() => void (softAp() ? controller.scanSoftAp() : workspace.refresh())} />;
  const lanScanAction = () => <Action label={t(lanBusy() ? "connection.scanning" : "connection.scan")} icon="search" busy={lanBusy()}
    accessibilityLabel={t("connection.scanLanDevices")}
    variant={mobile ? "quiet" : "outline"} disabled={wifiOwnsWork()} onPress={() => void scanLan()} />;

  /** 连接方式切换：桌面为分段控件/Fluent 下划线页签，iOS 为系统分段控件，Android 为 M3 下划线页签。 */
  function Kinds() {
    return <Segments fill label={t("connection.kind")} items={transports()} value={kind()} onChange={workspace.changeConnectionKind} />;
  }

  function Status() {
    return <>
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
    </>;
  }

  function Picker() {
    return <View class={mobile ? "gap-6" : "gap-5"}>
      <If when={kind() === "serial"}>
        <SerialForm preferences={props.preferences} workspace={workspace} onConnected={props.onClose} />
      </If>
      <If when={wifi()}>
        <If when={hostWifiAdapterMissing(props.capabilities)}>
          <WifiInfo warning title={t("connection.hostWifiAdapterUnavailable")} detail={t("connection.hostWifiAdapterUnavailableDescription")} />
        </If>
        <ListSection title={t("connection.wifiLanTitle")} description={t("connection.wifiLanDescription")} action={lanScanAction()}>
          <Notice message={lanError()} tone="destructive" />
          <Notice tone="warning" message={lanScanned() && !lanBusy() && !lanError() && lanDevices().length === 0 ? t("connection.wifiLanEmpty") : ""} />
          <If when={lanDevices().length > 0}>
            <DeviceList items={lanDevices()} key={device => device.deviceId}>{(device, index) =>
              <DeviceChoice icon="wifi" separated={index() > 0}
                name={identifyDevice(device().advertisedName, locale(), device().profileId).displayName}
                detail={device().productNumber ?? device().model}
                trusted={device().trusted} t={t} disabled={wifiOwnsWork() || lanBusy()} onPress={() => void pickLan(device())} />}
            </DeviceList>
          </If>
        </ListSection>
        <If when={mobile} else={<>
          <View class="gap-2">
            <View class="flex-row items-center gap-2">
              <View class="h-px flex-1 bg-border" />
              <Text class="text-xs font-medium text-muted-foreground" role="header">{t("connection.wifiProvisionNewDevice")}</Text>
              <View class="h-px flex-1 bg-border" />
            </View>
            <Segments cards fill label={t("connection.provisionMethod")} items={methods()} value={wifiMethod()} onChange={value => void changeWifiMethod(value)} />
            <If when={retryable()}>{retryAction()}</If>
          </View>
          <WifiInfo title={t("connection.currentWifi")} detail={currentWifiText()} />
        </>}>
          <FormSection title={t("connection.wifiProvisionNewDevice")} action={retryable() ? retryAction() : undefined}>
            <Each of={methods()} key={method => method.id}>{(method, index) =>
              <ChoiceRow title={method().label} detail={method().hint || t(method().id === "softap" ? "connection.provisionSoftApDetail" : "connection.provisionBleDetail")}
                warning={!!method().hint} selected={wifiMethod() === method().id} disabled={method().disabled} separated={index() > 0}
                onPress={() => void changeWifiMethod(method().id)} />}
            </Each>
          </FormSection>
          <FormSection footer={mobileWifiNotice()} action={
            <Action label={t("connection.refreshWifiNetwork")} icon="refresh" variant="quiet"
              busy={workspace.isWifiNetworkLoading()} disabled={wifiOwnsWork()}
              onPress={() => void workspace.refreshCurrentWifiNetwork(workspace.resetConnectionFeedback())} />
          }>
            <ValueRow label={t("connection.currentWifi")} value={currentWifiText()} icon="wifi" tone={workspace.currentWifiNetwork() ? "primary" : "muted"} />
          </FormSection>
        </If>
      </If>
      <If when={prefixSoftApJoin()}>
        <FormSection footer={t("connection.wifiSoftApPrefixHint")}>
          <FormActionRow label={t("connection.wifiSoftApPrefixStart")} disabled={wifiOwnsWork()}
            onPress={() => {
              workspace.resetConnectionFeedback();
              pair({ transport: "softap", device: null });
            }} />
        </FormSection>
      </If>
      <If when={kind() !== "serial" && !prefixSoftApJoin()}>
        <ListSection title={t("connection.selectDevice")} action={scanAction()}>
          <If when={!emptyDeviceList()} else={
            <EmptyState class={mobile ? `min-h-44 ${groupClass}` : "min-h-48 rounded-(--radius-card) bg-surface-muted"}
              icon={wifi() ? "wifi" : "bluetooth"} busy={scanBusy()}
              title={t(scanBusy() ? "connection.scanningTitle" : "connection.emptyTitle")}
              description={t(scanBusy() ? "connection.scanningHint" : "connection.emptyHint")} />
          }>
            <If when={softAp()} else={
                <DeviceList items={workspace.bluetoothDevices()} key={device => device.peripheralId}>{(device, index) => {
                  const presentation = computed(() => identifyDevice(device().advertisedName, locale()));
                  return <DeviceChoice icon={deviceIcons[presentation().type]} name={device().alias ?? presentation().displayName}
                    detail={device().advertisedName} trusted={device().trusted} signal={rssiSignal(device().rssi)} t={t}
                    separated={index() > 0} disabled={wifiOwnsWork() || (wifi() && methodAvailability()?.available === false)}
                    forget={device().trusted ? () => props.forget(device().peripheralId, device().alias ?? device().advertisedName) : undefined}
                    onPress={() => void pickBle(device())} />;
                }}</DeviceList>
              }>
                <DeviceList items={onboarding().softApDevices} key={device => device.id}>{(device, index) => {
                  const presentation = computed(() => identifyDevice(device().ssid, locale()));
                  return <DeviceChoice icon={deviceIcons[presentation().type]} name={presentation().displayName} detail={device().ssid}
                    signal={rssiSignal(device().rssi)} t={t} separated={index() > 0}
                    disabled={wifiOwnsWork() || methodAvailability()?.available === false}
                    onPress={() => {
                      workspace.resetConnectionFeedback();
                      pair({ transport: "softap", device: device() });
                    }} />;
                }}</DeviceList>
              </If>
          </If>
        </ListSection>
      </If>
    </View>;
  }

  /** 桌面配对对话框的内容。 */
  function PairDialog(props: { target: () => PairingTarget }) {
    return <>
      <Text class="text-sm font-semibold text-muted-foreground" style={{ numberOfLines: 1 }}>{pairingIdentity(props.target())}</Text>
      <Notice message={interfaceNotice()} tone="warning" />
      <Notice message={errorText()} tone="destructive" />
      <If when={busy()}><ProgressBar label={progressText()} /></If>
      <If when={aliasRequired()}>
        <Field label={t("connection.deviceAlias")} value={alias()} onChange={alias.set} maxLength={64}
          onSubmit={() => void submit()} autoFocus disabled={wifiOwnsWork()} />
      </If>
      <Field label={t("connection.bluetoothPairingPin")} value={pin()} onChange={updatePin}
        onSubmit={() => void submit()} masked numeric maxLength={6} autoComplete="one-time-code"
        autoFocus={!aliasRequired()} disabled={wifiOwnsWork()} />
      <CheckOption label={t("connection.trustDevice")} hint={t("connection.trustDeviceHint")}
        checked={remember()} onChange={remember.set} disabled={wifiOwnsWork()} />
      <View class="flex-row justify-end gap-2">
        <Action label={t("connection.cancel")} variant="quiet" disabled={wifiOwnsWork() && !canCancelOnboarding()}
          onPress={() => { if (canCancelOnboarding()) void cancelOnboarding(); else closePairing(); }} />
        <Action label={submitLabel(props.target())} variant="primary" disabled={!canSubmit()} onPress={() => void submit()} />
      </View>
    </>;
  }

  /** 手机配对页：设备信息、分组表单、系统开关，主操作在表单末尾；返回即取消。 */
  function PairPage(props: { target: () => PairingTarget }) {
    let pinInput: { focus(): void } | undefined;
    let wifiPasswordInput: { focus(): void } | undefined;
    const pinAccessory = platform.os === "ios" ? "pairing-pin-actions" : undefined;
    const needsManualPassword = () => !!passwordSsid() && !usingSavedWifiPassword();
    effect(() => {
      // 当已保存密码认证失败并自动切回手动输入态时，平滑聚焦到密码输入框便于立即修正。
      if (savedPasswordRejected() && needsManualPassword()) {
        setTimeout(() => wifiPasswordInput?.focus(), 80);
      }
    });
    const presentation = () => {
      const target = props.target();
      const name = target.transport === "softap" ? target.device?.ssid ?? "" : target.device.advertisedName;
      return identifyDevice(name, locale(), target.transport === "lan" ? target.device.profileId : undefined);
    };
    const transportLabel = () => props.target().transport === "bluetooth" ? t("status.bluetooth")
      : props.target().transport === "softap" ? t("connection.wifiSoftApSsid") : "Wi-Fi";
    return <View class="gap-6">
      <If when={!prefixTarget()}>
        <View class="flex-row items-center gap-3 px-1">
          <View class="size-12 shrink-0 items-center justify-center rounded-(--radius-card) bg-primary/10" style={continuousCornerStyle}>
            <AppIcon name={deviceIcons[presentation().type]} size={26} tone="primary" />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-[17px] font-semibold text-foreground" style={{ numberOfLines: 1 }}>{pairingIdentity(props.target())}</Text>
            <Text class="text-[13px] text-muted-foreground" style={{ numberOfLines: 1 }}>{transportLabel()}</Text>
          </View>
        </View>
      </If>
      <Notice message={interfaceNotice()} tone="warning" />
      <Notice message={errorText()} tone="destructive" />
      <If when={provisioning() && !prefixTarget() && !mobileProvisioning() && pairingWifiNetwork()?.canShareCredentials === false}>
        <Notice message={t("connection.wifiOnboardingDeviceCapabilityUnknown")} tone="warning" />
      </If>
      <If when={provisioning() && mobileProvisioning()?.kind !== "system" && !workspace.isWifiNetworkLoading() && !pairingWifiNetwork()}>
        <Notice message={t("connection.wifiOnboardingMobileNetworkRequired")} tone="warning" />
      </If>
      <If when={busy()}><ProgressBar label={progressText()} /></If>
      <FormSection fields footer={props.target().transport === "softap" ? t("connection.softApJoinHint") : undefined}>
        <If when={aliasRequired()}>
          <FormInput label={t(prefixTarget() ? "connection.deviceAliasOptional" : "connection.deviceAlias")} value={alias()} onChange={alias.set} maxLength={64}
            returnKeyType="next" onSubmit={() => pinInput?.focus()} disabled={wifiOwnsWork()} />
        </If>
        <FormInput ref={ref => { pinInput = ref; }} separated={aliasRequired()} label={t("connection.bluetoothPairingPin")}
          value={pin()} onChange={updatePin} placeholder={t("connection.pinPlaceholder")} masked numeric maxLength={6}
          inputAccessoryViewID={pinAccessory} autoComplete="one-time-code" autoFocus={!aliasRequired() || prefixTarget()} returnKeyType={needsManualPassword() ? "next" : "go"}
          onSubmit={() => { if (needsManualPassword()) wifiPasswordInput?.focus(); else void submit(); }} disabled={wifiOwnsWork()} />
      </FormSection>
      {pinAccessory && <InputAccessoryView nativeID={pinAccessory} class="flex-row justify-end border-t border-border bg-surface px-2">
        <Action label={t(needsManualPassword() ? "mobile.keyboardNext" : "mobile.keyboardDone")} variant="quiet"
          onPress={() => { if (needsManualPassword()) wifiPasswordInput?.focus(); else Keyboard.dismiss(); }} />
      </InputAccessoryView>}
      <If when={passwordSsid()}>{ssid =>
        <If when={usingSavedWifiPassword()} else={
          <FormSection title={t("connection.currentWifi")} fields footer={t("connection.routerWifiPasswordSaveHint")}>
            <ValueRow label={t("connection.currentWifi")} value={ssid()} icon="wifi" tone="primary" />
            <FormInput ref={ref => { wifiPasswordInput = ref; }} label={t("connection.routerWifiPassword")} separated
              value={wifiPassword()?.ssid === ssid() ? wifiPassword()?.value ?? "" : ""}
              onChange={value => {
                savedPasswordRejected.set(false);
                wifiPassword.set({ ssid: ssid(), value });
              }}
              error={passwordError()}
              placeholder={pairingWifiNetwork()?.passwordRequired === undefined ? t("connection.routerWifiPasswordOptional") : undefined}
              masked maxLength={32} returnKeyType="go" onSubmit={() => void submit()} disabled={wifiOwnsWork()} />
            <If when={hasSavedWifiPassword()}>
              <FormActionRow separated label={t("connection.useSavedWifiPassword")} tone="primary" disabled={wifiOwnsWork()}
                onPress={() => {
                  savedPasswordRejected.set(false);
                  editingWifiPasswordForSsid.set(null);
                  wifiPassword.set(null);
                }} />
            </If>
          </FormSection>
        }>
          <FormSection title={t("connection.currentWifi")} footer={t("connection.savedWifiPasswordReadyHint")}>
            <ValueRow label={t("connection.currentWifi")} value={ssid()} icon="wifi" tone="primary" />
            <ValueRow separated label={t("connection.routerWifiPassword")} value={t("connection.savedWifiPasswordStatus")} icon="info" tone="success" />
            <FormActionRow separated label={t("connection.changeWifiPassword")} tone="primary" disabled={wifiOwnsWork() || forgettingPassword()}
              onPress={() => {
                savedPasswordRejected.set(false);
                editingWifiPasswordForSsid.set(ssid());
                wifiPassword.set({ ssid: ssid(), value: "" });
                setTimeout(() => wifiPasswordInput?.focus(), 60);
              }} />
            <FormActionRow separated label={t("connection.forgetSavedWifiPassword")} tone="destructive" disabled={wifiOwnsWork() || forgettingPassword()}
              onPress={() => void forgetSavedWifiPassword(ssid())} />
          </FormSection>
        </If>}
      </If>
      <FormSection footer={t("connection.trustDeviceHint")}>
        <FormSwitch label={t("connection.trustDevice")} checked={remember()} onChange={remember.set} disabled={wifiOwnsWork()} />
      </FormSection>
      <View class="gap-2">
        <Action label={submitLabel(props.target())} variant="primary" busy={busy()} disabled={!canSubmit()} onPress={() => void submit()} />
        <If when={canCancelOnboarding()}>
          <Action label={t("connection.cancelProvisioning")} variant="quiet" onPress={() => void cancelOnboarding()} />
        </If>
      </View>
    </View>;
  }

  return {
    t, pending, recovering, wifiOwnsWork, pairingTitle, close, closePairing,
    Kinds, Status, Picker, PairDialog, PairPage,
  };
}

export type ConnectionFlowModel = ReturnType<typeof createConnectionFlow>;

/** 桌面：添加设备与配对是两个对话框。 */
export function ConnectionFlow(props: ConnectionFlowProps) {
  const flow = createConnectionFlow(props);
  const t = flow.t;
  return <>
    <Modal title={t("overview.addDevice")} open width={768} onClose={() => void flow.close()} locked={flow.wifiOwnsWork()}
      actions={<Action label={t("connection.close")} icon="close" iconOnly variant="quiet"
        disabled={flow.wifiOwnsWork()} onPress={() => void flow.close()} />}>
      <flow.Kinds />
      <flow.Status />
      <Scroll class="min-h-0 shrink" style={{ maxHeight: 520 }}>
        <flow.Picker />
      </Scroll>
    </Modal>
    <If when={flow.recovering() ? null : flow.pending()}>{target => (
      <Modal title={flow.pairingTitle()} width={448} open locked={flow.wifiOwnsWork()} onClose={flow.closePairing}>
        <flow.PairDialog target={target} />
      </Modal>
    )}</If>
  </>;
}

/** 列表区块：桌面为带标题的区块；手机为分组标题 + 内容 + 脚注说明。 */
function ListSection(props: { title: string; description?: string; action?: JSX.Element; children?: JSX.Element }) {
  if (!mobile) {
    return <Section plain title={props.title} actions={props.action}>
      <If when={props.description}>{description => <Copy text={description()} small />}</If>
      {props.children}
    </Section>;
  }
  return <View class="shrink-0 gap-2">
    <FormHeader title={props.title} action={props.action} />
    {props.children}
    <If when={props.description}>{description =>
      <Text class="px-4 text-[13px] leading-[18px] text-muted-foreground">{description()}</Text>}
    </If>
  </View>;
}

/** 随所在页面或对话框滚动的扫描结果，桌面双列、手机单列。 */
function DeviceList<T>(props: {
  items: readonly T[];
  key: (item: T) => string;
  children: (item: () => T, index: () => number) => JSX.Element;
}) {
  if (mobile) {
    return <View class={groupClass} style={continuousCornerStyle}>
      <List each={props.items} viewport="parent" keyExtractor={item => props.key(item)}>{props.children}</List>
    </View>;
  }
  return <List each={props.items} viewport="parent" numColumns={2} estimatedItemSize={68}
    contentStyle={{ gap: 8 }} keyExtractor={props.key}>{props.children}</List>;
}
function WifiInfo(props: { title: string; detail: string; warning?: boolean; actions?: JSX.Element }) {
  return <View class={`flex-row shrink-0 items-center gap-3 rounded-(--radius-card) border p-3 ${props.warning
    ? "border-warning-border bg-warning-surface" : "border-primary/25 bg-primary/5"}`}
    style={continuousCornerStyle}
    role={props.warning ? "alert" : undefined}>
    <View class={`size-10 shrink-0 items-center justify-center rounded-(--radius) ${props.warning ? "bg-warning/10" : "bg-primary/10"}`} style={continuousCornerStyle}>
      <AppIcon name="wifi" tone={props.warning ? "warning" : "primary"} />
    </View>
    <View class="min-w-0 flex-1 gap-1">
      <Text class={props.warning ? "text-sm font-semibold text-foreground" : "text-xs font-medium text-muted-foreground"}>{props.title}</Text>
      <Text class={props.warning ? "text-xs text-muted-foreground" : "text-base font-semibold text-foreground"}>{props.detail}</Text>
    </View>
    {props.actions}
  </View>;
}

function DeviceChoice(props: {
  icon: AppIconName; name: string; detail: string; trusted?: boolean; disabled: boolean; signal?: SignalLevel;
  separated?: boolean; t: Preferences["t"]; onPress: () => void; forget?: () => void;
}) {
  const strength = () => props.signal === "strong" ? 3 : props.signal === "medium" ? 2 : props.signal === "weak" ? 1 : 0;
  const signalLabel = () => props.signal ? props.t(signalLabels[props.signal]) : undefined;
  const label = () => [props.t("connection.connect"), props.name, props.detail,
    props.trusted ? props.t("connection.trusted") : null, signalLabel()].filter(Boolean).join(" · ");
  if (mobile) {
    return <ListRow icon={props.icon} title={props.name} detail={props.detail} accessibilityLabel={label()}
      separated={props.separated} disabled={props.disabled} onPress={props.onPress}
      accessory={<View class="shrink-0 flex-row items-center gap-2">
        <If when={props.trusted}><Badge label={props.t("connection.trusted")} tone="success" /></If>
        <If when={props.signal}>{level => (
          <View class="flex-row items-end gap-0.5" accessible={false}>
            <Each of={[6, 10, 14]}>{(height, index) => <View
              class={`w-1 rounded-sm ${signalColors[level()]} ${index() < strength() ? "" : "opacity-20"}`}
              style={{ height: height() }} />}</Each>
          </View>
        )}</If>
      </View>}
      trailing={props.forget ? <Action label={props.t("device.forget")} icon="trash" iconOnly variant="danger"
        disabled={props.disabled} onPress={() => props.forget?.()} /> : undefined} />;
  }
  return <View class="flex-row min-w-0 items-center gap-1 rounded-(--radius-card) border border-border bg-card p-2 hover:border-primary/40 transition-colors duration-150 motion-reduce:transition-none"
    style={continuousCornerStyle}>
    <Tap class="min-w-0 flex-1 flex-row items-center gap-3 rounded-(--radius) p-1 "
      disabled={props.disabled} accessibilityLabel={label()} onPress={props.onPress}>
      <View class="size-11 shrink-0 items-center justify-center rounded-(--radius-card) bg-primary/10" style={continuousCornerStyle}>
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
          tooltip={<TooltipLabel label={signalLabel() ?? ""} />}>
          <Each of={[6, 10, 14]}>{(height, index) => <View
            class={`w-1 rounded-sm ${signalColors[level()]} ${index() < strength() ? "" : "opacity-20"}`}
            style={{ height: height() }} />}</Each>
        </View>
      )}</If>
    </Tap>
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
