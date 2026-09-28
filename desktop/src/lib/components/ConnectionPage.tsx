import DesktopDialog from "./DesktopDialog";
import SerialConnectionForm from "./SerialConnectionForm";
import type { SerialConnectInput } from "$lib/serial-client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { disconnectBleDevice } from "$lib/ble-client";
import {
  defaultDeviceAlias,
  identifyDevice,
} from "$lib/device-identification";
import {
  bluetoothKindAvailable,
  hostWifiAdapterMissing,
  type HostLinkCapabilities,
} from "$lib/host-capabilities";
import { useI18n } from "$lib/i18n-react";
import { scanLanWifiDevices } from "$lib/wifi-client";
import type {
  BleDevice,
  ConnectionKind,
  CurrentWifiNetwork,
  LanWifiDevice,
  TrustedWifiConnectResult,
} from "$lib/types";
import { inputBase } from "$lib/ui";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
import {
  wifiOnboardingClient,
  type WifiOnboardingEndpoint,
  type WifiOnboardingMethod,
  type WifiOnboardingStartResult,
} from "$lib/wifi-onboarding-client";
import {
  allocateWifiOnboardingGeneration,
  WifiOnboardingController,
  type WifiOnboardingControllerState,
} from "$lib/wifi-onboarding-controller";
import {
  autoScannedList,
  pairingDialogRequiresAlias,
  requiresPairingDialog,
} from "$lib/device-selection";
import AppIcon from "./AppIcon";
import DeviceTypeIcon from "./DeviceTypeIcon";
import SignalIndicator from "./SignalIndicator";

type Props = {
  onConnectSerial: (input: SerialConnectInput) => Promise<boolean>;
  initialPairingDevice?: BleDevice | null;
  connectionKind: ConnectionKind;
  hostCapabilities: HostLinkCapabilities | null;
  devices: BleDevice[];
  currentWifiNetwork: CurrentWifiNetwork | null;
  isWifiNetworkLoading: boolean;
  isWifiProvisioning: boolean;
  isRefreshing: boolean;
  isConnecting: boolean;
  connectionError: string;
  onConnectionFlowReset: () => void;
  onControllerBusyChange: (busy: boolean) => void;
  onKindChange: (kind: ConnectionKind) => void;
  onConnectWifiDevice: (
    device: BleDevice,
    alias: string,
    pairingPin?: string,
  ) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onConnectWifiOnboarding: (
    endpoint: WifiOnboardingEndpoint,
    result: WifiOnboardingStartResult,
    isCancelled: () => boolean,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) => boolean | Promise<boolean>;
  onConnectLanWifi: (
    device: LanWifiDevice,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) => boolean | Promise<boolean>;
  onConnectTrustedWifi: (
    deviceId: string,
  ) => TrustedWifiConnectResult | Promise<TrustedWifiConnectResult>;
  onConnectBluetooth: (
    device: BleDevice,
    alias: string,
    pairingPin: string | undefined,
    rememberTrust: boolean,
  ) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onRequestForget: (device: BleDevice) => void;
  onRefresh: () => void;
  onClose: () => void;
};

function isControllerBusy(state: WifiOnboardingControllerState) {
  return (
    state.phase === "preparing" ||
    state.phase === "provisioning" ||
    state.phase === "waitingForDeviceNetwork" ||
    state.phase === "connectingTelemetry" ||
    state.phase === "cancelling"
  );
}

export default function ConnectionPage(props: Props) {
  const { locale, t } = useI18n();
  const pairingTrigger = useRef<HTMLButtonElement>(null);
  const controllerRef = useRef<WifiOnboardingController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new WifiOnboardingController(
      wifiOnboardingClient,
      allocateWifiOnboardingGeneration,
    );
  }
  const controller = controllerRef.current;
  const [onboarding, setOnboarding] =
    useState<WifiOnboardingControllerState>(controller.snapshot());
  const [pairingPinDraft, setPairingPinDraft] = useState("");
  const [rememberTrust, setRememberTrust] = useState(false);
  const [aliasDraft, setAliasDraft] = useState(
    props.initialPairingDevice
      ? defaultDeviceAlias(
          props.initialPairingDevice.advertisedName,
          locale,
          props.initialPairingDevice.alias,
        )
      : "",
  );
  const [softApSsidDraft, setSoftApSsidDraft] = useState("");
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(
    props.initialPairingDevice ?? null,
  );
  const [pendingLanDevice, setPendingLanDevice] =
    useState<LanWifiDevice | null>(null);
  const [lanDevices, setLanDevices] = useState<LanWifiDevice[]>([]);
  const [isScanningLan, setIsScanningLan] = useState(false);
  const [lanScanError, setLanScanError] = useState("");
  const preparedRef = useRef(false);
  const autoScannedKeyRef = useRef<string | null>(null);

  useEffect(
    () => controller.subscribe(setOnboarding),
    [controller],
  );

  useEffect(
    () => () => {
      void controller.cancel();
    },
    [controller],
  );

  useEffect(() => {
    if (props.connectionKind !== "wifi" || preparedRef.current) {
      return;
    }
    preparedRef.current = true;
    void controller.prepare();
  }, [controller, props.connectionKind]);

  const bluetoothAvailable = bluetoothKindAvailable(props.hostCapabilities);
  const controllerBusy = isControllerBusy(onboarding);
  const controllerOwnsWork =
    controllerBusy || onboarding.isScanningSoftAp;
  const isBusy =
    props.isConnecting ||
    props.isWifiProvisioning ||
    controllerBusy;
  const wifiProvisionMethod = onboarding.method;
  const softApDevices: BleDevice[] = onboarding.softApDevices.map(
    (device) => ({
      peripheralId: device.id,
      advertisedName: device.ssid,
      // No alias: the list then falls back to the device type, matching how the
      // Bluetooth list titles its entries. The model lives in the SSID below it.
      alias: undefined,
      rssi: device.rssi,
      lastConnected: false,
      trusted: false,
    }),
  );
  const visibleDevices =
    props.connectionKind === "wifi" &&
    wifiProvisionMethod === "softap"
      ? softApDevices
      : props.devices;
  const listIsRefreshing =
    props.connectionKind === "wifi" &&
    wifiProvisionMethod === "softap"
      ? onboarding.isScanningSoftAp
      : props.isRefreshing;
  const methodCapability =
    onboarding.capabilities?.methods[wifiProvisionMethod] ?? null;
  const localInterfaceUnavailable =
    onboarding.error?.code === "interfaceUnavailable" ||
    onboarding.error?.code === "methodUnavailable";
  const bluetoothUnavailableError =
    props.connectionKind === "bluetooth" &&
    props.connectionError === t("error.bluetoothUnavailable");
  const localError = onboarding.error && !localInterfaceUnavailable
    ? onboardingErrorText(onboarding.error.code)
    : "";
  const connectionError = bluetoothUnavailableError
    ? localError
    : props.connectionError || localError;
  const unavailableInterfaceNotice = bluetoothUnavailableError
    ? t("connection.wifiCapabilityBluetoothUnavailable")
    : localInterfaceUnavailable && onboarding.error
      ? onboardingErrorText(onboarding.error.code)
      : "";
  const aliasRequired = pairingDialogRequiresAlias(
    props.connectionKind,
    pendingDevice,
    pendingLanDevice !== null,
  );

  // Scan on open, and again when switching to a method that shows this list, so
  // the user never picks from a cache left over from app start.
  const autoScanKey =
    autoScannedList(props.connectionKind, wifiProvisionMethod) === null
      ? null
      : `${props.connectionKind}:${wifiProvisionMethod}`;
  useEffect(() => {
    if (autoScanKey === null || autoScannedKeyRef.current === autoScanKey) return;
    if (props.isRefreshing || isBusy) return;
    // Waits for the probe: an unresolved one reads as available, which would
    // start the one scan an adapterless machine can only fail. The parent probes
    // at startup, so by the time this dialog opens the answer is normally in.
    if (props.hostCapabilities === null || !bluetoothAvailable) return;
    autoScannedKeyRef.current = autoScanKey;
    props.onRefresh();
  }, [
    autoScanKey,
    props.isRefreshing,
    isBusy,
    props.hostCapabilities,
    bluetoothAvailable,
    props.onRefresh,
  ]);

  useEffect(() => {
    if (onboarding.phase !== "waitingForNetworkRestore") return;
    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const restore = async () => {
      await controller.restoreNetwork(connectTelemetry);
      if (!stopped && controller.snapshot().phase === "waitingForNetworkRestore") {
        retryTimer = setTimeout(() => void restore(), 2_000);
      }
    };
    void restore();
    return () => {
      stopped = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [controller, onboarding.phase]);

  useEffect(() => {
    props.onControllerBusyChange(controllerOwnsWork);
    return () => props.onControllerBusyChange(false);
  }, [controllerOwnsWork, props.onControllerBusyChange]);

  function onboardingErrorText(
    code: WifiOnboardingControllerState["error"] extends infer ErrorState
      ? ErrorState extends { code: infer Code }
        ? Code
        : never
      : never,
  ) {
    switch (code) {
      case "interfaceUnavailable":
        return t("connection.wifiOnboardingInterfaceUnavailable");
      case "deviceNotReceived":
        return t("connection.wifiOnboardingDeviceNotReceived");
      case "pairingPinInvalid":
        return t("connection.wifiOnboardingPairingPinInvalid");
      case "pairingPinLocked":
        return t("connection.wifiOnboardingPairingPinLocked");
      case "wifiCredentialsRejected":
        return t("connection.wifiOnboardingCredentialsRejected");
      case "hostWifiCredentialsUnavailable":
        return t("connection.wifiOnboardingHostCredentialsUnavailable");
      case "targetWifiBandUnsupported":
        return t("connection.wifiOnboardingTargetBandUnsupported");
      case "targetWifiNotFound":
        return t("connection.wifiOnboardingTargetNotFound");
      case "deviceWifiScanFailed":
        return t("connection.wifiOnboardingDeviceScanFailed");
      case "wifiAuthenticationFailed":
        return t("connection.wifiOnboardingAuthenticationFailed");
      case "wifiAssociationFailed":
        return t("connection.wifiOnboardingAssociationFailed");
      case "wifiDhcpFailed":
        return t("connection.wifiOnboardingDhcpFailed");
      case "wifiSecurityUnsupported":
        return t("connection.wifiOnboardingSecurityUnsupported");
      case "wifiModuleUnavailable":
        return t("connection.wifiOnboardingModuleUnavailable");
      case "wifiModeUnsupported":
        return t("connection.wifiOnboardingModeUnsupported");
      case "wifiProvisionSuperseded":
        return t("connection.wifiOnboardingSuperseded");
      case "wifiModuleError":
        return t("connection.wifiOnboardingModuleError");
      case "softApJoinFailed":
        return t("connection.wifiOnboardingSoftApJoinFailed");
      case "wlanAccessDenied":
        return t("connection.wifiOnboardingWlanAccessDenied");
      case "broadcastReplyBlocked":
        return t("connection.wifiOnboardingBroadcastReplyBlocked");
      case "deviceNetworkUnreachable":
        return t("connection.wifiOnboardingDeviceUnreachable");
      case "networkRestoreFailed":
        return t("connection.wifiOnboardingRestoreFailed");
      case "methodUnavailable":
        return t("connection.wifiOnboardingMethodUnavailable");
      case "operationBusy":
        return t("connection.wifiOnboardingBusy");
      case "timedOut":
        return t("connection.wifiOnboardingTimedOut");
      case "cancelFailed":
        return t("connection.wifiOnboardingCancelFailed");
      default:
        return t("connection.wifiOnboardingFailed");
    }
  }

  function capabilityReason(method: WifiOnboardingMethod) {
    const reason = onboarding.capabilities?.methods[method].reasonCode;
    switch (reason) {
      case "bluetoothAdapterUnavailable":
        return t("connection.wifiCapabilityBluetoothUnavailable");
      case "wifiAdapterUnavailable":
        return t("connection.wifiCapabilityWifiUnavailable");
      case "networkManagerUnavailable":
        return t("connection.wifiCapabilityNetworkManagerUnavailable");
      case "softApRouteConflict":
        return t("connection.wifiCapabilityRouteConflict");
      default:
        return "";
    }
  }

  function progressText() {
    if (props.connectionKind === "serial") return t("serial.connecting");
    if (props.connectionKind === "bluetooth") {
      return t("connection.bluetoothProgress");
    }
    if (wifiProvisionMethod === "ble") {
      return t("connection.wifiPairingProgress");
    }
    switch (onboarding.phase) {
      case "preparing":
        return t("connection.wifiOnboardingPreparing");
      case "waitingForDeviceNetwork":
        return t("connection.wifiOnboardingWaitingForNetwork");
      case "waitingForNetworkRestore":
        return t("connection.wifiOnboardingWaitingForRestore");
      case "connectingTelemetry":
        return t("connection.wifiOnboardingConnecting");
      case "cancelling":
        return t("connection.wifiOnboardingCancelling");
      default:
        return t("connection.wifiSoftApProgress");
    }
  }

  function openPairingDialog(device: BleDevice) {
    setPendingLanDevice(null);
    setPendingDevice(device);
    setAliasDraft(
      defaultDeviceAlias(device.advertisedName, locale, device.alias),
    );
    setPairingPinDraft("");
    setRememberTrust(false);
  }

  function openLanPairingDialog(device: LanWifiDevice) {
    setPendingDevice(null);
    setPendingLanDevice(device);
    setAliasDraft(
      defaultDeviceAlias(
        device.advertisedName,
        locale,
        device.alias,
        device.profileId,
      ),
    );
    setPairingPinDraft("");
    setRememberTrust(false);
  }

  async function selectDevice(device: BleDevice) {
    if (
      props.connectionKind === "wifi" &&
      wifiProvisionMethod === "softap"
    ) {
      const softApDevice = onboarding.softApDevices.find(
        (candidate) => candidate.id === device.peripheralId,
      );
      if (!softApDevice) return;
      setSoftApSsidDraft(softApDevice.ssid);
      openPairingDialog(device);
      return;
    }
    if (requiresPairingDialog(props.connectionKind, device)) {
      openPairingDialog(device);
      return;
    }

    const alias = defaultDeviceAlias(device.advertisedName, locale, device.alias);
    const result = props.connectionKind === "wifi"
      ? await props.onConnectWifiDevice(device, alias)
      : await props.onConnectBluetooth(device, alias, undefined, true);
    if (result === "pairing-required") openPairingDialog(device);
  }

  function closePairingDialog() {
    if (isBusy) return;
    setPendingDevice(null);
    setPendingLanDevice(null);
    setAliasDraft("");
    setPairingPinDraft("");
    setRememberTrust(false);
  }

  async function connectTelemetry(
    endpoint: WifiOnboardingEndpoint,
    result: WifiOnboardingStartResult,
    isCancelled: () => boolean,
  ) {
    const connected = await props.onConnectWifiOnboarding(
      endpoint,
      result,
      isCancelled,
      aliasDraft.trim() || result.advertisedName,
      pairingPinDraft,
      rememberTrust,
    );
    if (!connected) {
      throw new Error("telemetry connection failed");
    }
  }

  async function connectPendingDevice() {
    if (pendingLanDevice) {
      const connected = await props.onConnectLanWifi(
        pendingLanDevice,
        aliasDraft.trim(),
        pairingPinDraft,
        rememberTrust,
      );
      if (connected) closePairingDialog();
      return;
    }
    if (!pendingDevice) return;
    if (
      props.connectionKind === "wifi" &&
      wifiProvisionMethod === "softap"
    ) {
      const result = await startSoftAp();
      if (result) closePairingDialog();
      return;
    }
    const alias = aliasDraft.trim();
    if (
      props.connectionKind === "wifi" &&
      wifiProvisionMethod === "ble"
    ) {
      const connected = await controller.startBle(
        pendingDevice,
        () =>
          props.onConnectWifiDevice(
            pendingDevice,
            alias,
            pairingPinDraft,
          ),
        connectTelemetry,
        disconnectBleDevice,
      );
      if (connected) closePairingDialog();
      return;
    }
    const result = await props.onConnectBluetooth(
      pendingDevice,
      alias,
      pairingPinDraft,
      rememberTrust,
    );
    if (result === "connected") closePairingDialog();
  }

  async function startSoftAp() {
    if (
      !/^TS-[A-Za-z0-9-]+-SETUP$/.test(softApSsidDraft) ||
      aliasDraft.trim().length === 0
    ) {
      return null;
    }
    return controller.start(
      {
        method: "softap",
        softApSsid: softApSsidDraft,
        pairingPin: pairingPinDraft,
      },
      connectTelemetry,
    );
  }


  async function scanSoftAp() {
    await controller.scanSoftAp();
  }

  async function scanLan() {
    setIsScanningLan(true);
    setLanScanError("");
    try {
      const devices = await scanLanWifiDevices();
      setLanDevices(devices);
      if (devices.length === 0) {
        setLanScanError(t("connection.wifiLanEmpty"));
      }
    } catch (error) {
      setLanDevices([]);
      void recordUiErrorDiagnosticEvent("wifiScan", error);
      setLanScanError(userFacingErrorText(locale, error, "wifiScan"));
    } finally {
      setIsScanningLan(false);
    }
  }

  async function selectLanDevice(device: LanWifiDevice) {
    props.onConnectionFlowReset();
    if (device.trusted) {
      const result = await props.onConnectTrustedWifi(device.deviceId);
      if (result === "pairing-required") openLanPairingDialog(device);
      return;
    }
    openLanPairingDialog(device);
  }

  async function selectWifiProvisionMethod(
    method: WifiOnboardingMethod,
  ) {
    props.onConnectionFlowReset();
    if (onboarding.method === method && onboarding.phase === "failed") {
      await controller.retry();
      return;
    }
    const selected = await controller.selectMethod(method);
    void selected;
  }

  async function cancelOnboarding() {
    await controller.cancel();
  }

  async function restoreOnboardingNetwork() {
    await controller.restoreNetwork(connectTelemetry);
  }

  async function closeConnectionPage() {
    if (onboarding.phase !== "idle" && !(await controller.cancel())) {
      return;
    }
    props.onClose();
  }

  return (
    <section className="connection-page">
      <header className="flex items-center justify-between border-b border-base-300 px-5 py-4">
        <h2 className="m-0 text-lg font-extrabold">
          {t("overview.addDevice")}
        </h2>
        <button
          className="btn btn-ghost btn-sm btn-square"
          type="button"
          disabled={isBusy}
          aria-label={t("connection.close")}
          onClick={() => void closeConnectionPage()}
        >
          <AppIcon name="close" className="size-5" />
        </button>
      </header>

      <div className="grid grid-cols-3 border-b border-base-300 bg-base-200/45 p-1.5" role="group" aria-label={t("connection.kind")}>
        <button
          className={`btn border-0 shadow-none ${bluetoothAvailable ? "" : "h-auto flex-col gap-0 py-1.5"} ${props.connectionKind === "bluetooth" ? "bg-base-100 text-primary" : "btn-ghost"}`}
          type="button"
          disabled={isBusy || !bluetoothAvailable}
          aria-pressed={props.connectionKind === "bluetooth"}
          title={
            bluetoothAvailable
              ? undefined
              : t("connection.wifiCapabilityBluetoothUnavailable")
          }
          onClick={() => props.onKindChange("bluetooth")}
        >
          <span className="flex items-center gap-2">
            <AppIcon name="bluetooth" className="size-5" />
            {t("status.bluetooth")}
          </span>
          {!bluetoothAvailable && (
            <span className="text-[11px] font-semibold text-warning">
              {t("connection.wifiCapabilityBluetoothUnavailable")}
            </span>
          )}
        </button>
        <button
          className={`btn border-0 shadow-none ${props.connectionKind === "wifi" ? "bg-base-100 text-primary" : "btn-ghost"}`}
          type="button"
          disabled={isBusy}
          aria-pressed={props.connectionKind === "wifi"}
          onClick={() => props.onKindChange("wifi")}
        >
          <AppIcon name="wifi" className="size-5" />
          Wi-Fi
        </button>
        <button className={`btn border-0 shadow-none ${props.connectionKind === "serial" ? "bg-base-100 text-primary" : "btn-ghost"}`} type="button" disabled={isBusy} aria-pressed={props.connectionKind === "serial"} onClick={()=>props.onKindChange("serial")}>{t("serial.label")}</button>
      </div>

      {unavailableInterfaceNotice && (
        <div
          className="alert alert-warning mx-5 mt-4 text-sm font-semibold"
          role="status"
        >
          <span className="min-w-0 flex-1">{unavailableInterfaceNotice}</span>
        </div>
      )}
      {connectionError && (
        <div
          className="alert alert-error mx-5 mt-4 text-sm font-semibold"
          role="alert"
        >
          <span className="min-w-0 flex-1">{connectionError}</span>
        </div>
      )}
      {onboarding.phase === "waitingForNetworkRestore" && (
        <div className="alert alert-warning mx-5 mt-4 items-start text-sm" role="status">
          <AppIcon name="wifi" className="mt-0.5 size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <strong className="block font-extrabold">
              {onboarding.pendingResult
                ? t("connection.wifiNetworkRestoreRequired")
                : t("connection.wifiNetworkRecovering")}
            </strong>
            <span className="mt-1 block text-xs opacity-70">
              {onboarding.pendingResult
                ? t("connection.wifiNetworkRestoreRequiredDescription")
                : t("connection.wifiNetworkRecoveringDescription")}
            </span>
          </div>
          <span className="loading loading-spinner loading-sm shrink-0" />
        </div>
      )}
      {isBusy && (
        <div
          className="alert alert-info mx-5 mt-4 gap-3 text-sm font-semibold"
          role="status"
          aria-live="polite"
        >
          <span className="loading loading-spinner loading-sm shrink-0" />
          {progressText()}
          {props.connectionKind === "wifi" && (
              <button
                className="btn btn-ghost btn-sm ml-auto"
                type="button"
                onClick={() => void cancelOnboarding()}
              >
                {t("connection.cancel")}
              </button>
            )}
        </div>
      )}

      {props.connectionKind === "serial" ? <SerialConnectionForm busy={isBusy} onConnect={props.onConnectSerial} /> : <div className="connection-content grid min-h-0 gap-4 p-5">
        {props.connectionKind === "wifi" && (
          <>
            {hostWifiAdapterMissing(props.hostCapabilities) && (
              <div className="alert alert-warning items-start text-sm" role="status">
                <AppIcon name="wifi" className="mt-0.5 size-5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <strong className="block font-extrabold">
                    {t("connection.hostWifiAdapterUnavailable")}
                  </strong>
                  <span className="mt-1 block text-xs opacity-70">
                    {t("connection.hostWifiAdapterUnavailableDescription")}
                  </span>
                </div>
              </div>
            )}
            <section className="grid gap-3 rounded-xl border border-base-300 bg-base-100 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="m-0 text-sm font-extrabold">
                    {t("connection.wifiLanTitle")}
                  </h3>
                  <p className="m-0 mt-1 text-xs text-base-content/55">
                    {t("connection.wifiLanDescription")}
                  </p>
                </div>
                <button
                  className={`btn btn-primary btn-sm gap-2${
                    isScanningLan ? " liquid-scan-pending" : ""
                  }`}
                  type="button"
                  disabled={isBusy || isScanningLan}
                  aria-busy={isScanningLan}
                  onClick={() => void scanLan()}
                >
                  {isScanningLan ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <AppIcon name="search" className="size-4" />
                  )}
                  {isScanningLan
                    ? t("connection.scanning")
                    : t("connection.scan")}
                </button>
              </div>
              {lanScanError && (
                <p className="m-0 rounded-lg bg-warning/10 px-3 py-2 text-xs font-semibold text-warning">
                  {lanScanError}
                </p>
              )}
              {lanDevices.length > 0 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {lanDevices.map((device) => {
                    const presentation = identifyDevice(
                      device.advertisedName,
                      locale,
                      device.profileId,
                    );
                    const modelAndNumber = device.productNumber ?? device.model;
                    return (
                      <button
                        key={device.deviceId}
                        className="flex min-w-0 items-center gap-3 rounded-xl border border-base-300 p-3 text-left transition-colors hover:border-primary/50 disabled:opacity-50"
                        type="button"
                        disabled={isBusy || isScanningLan}
                        onClick={(event) => { pairingTrigger.current = event.currentTarget; void selectLanDevice(device); }}
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                          <AppIcon name="wifi" className="size-5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <strong className="truncate text-sm">
                              {presentation.displayName}
                            </strong>
                            {device.trusted && (
                              <span className="badge badge-success badge-soft badge-xs shrink-0">
                                {t("connection.trusted")}
                              </span>
                            )}
                          </span>
                          <span className="block truncate text-xs text-base-content/45">
                            {modelAndNumber}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <div className="divider my-0 text-xs font-bold text-base-content/40">
              {t("connection.wifiProvisionNewDevice")}
            </div>
            <section className="grid gap-2" aria-label="Wi-Fi">
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("connection.provisionMethod")} onKeyDown={(event) => {
                const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'));
                const index = options.indexOf(event.target as HTMLButtonElement);
                if (index < 0) return;
                const next = event.key === "ArrowRight" || event.key === "ArrowDown" ? (index + 1) % options.length
                  : event.key === "ArrowLeft" || event.key === "ArrowUp" ? (index + options.length - 1) % options.length
                  : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : null;
                if (next === null) return;
                event.preventDefault();
                options[next].focus();
                options[next].click();
              }}>
                {(
                  [
                    {
                      id: "softap",
                      label: t("connection.wifiProvisionSoftAp"),
                    },
                    {
                      id: "ble",
                      label: t("connection.wifiProvisionBle"),
                    },
                  ] as const
                ).map((method) => {
                  const capability =
                    onboarding.capabilities?.methods[method.id] ?? null;
                  const selected =
                    wifiProvisionMethod === method.id;
                  return (
                    <button
                      key={method.id}
                      className={`grid min-w-0 place-items-center rounded-xl border p-3 text-center transition-colors ${
                        selected
                          ? "border-primary bg-primary/[0.06] text-primary"
                          : "border-base-300 bg-base-100 text-base-content/65"
                      } disabled:cursor-not-allowed disabled:opacity-45`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected || (onboarding.capabilities?.methods[wifiProvisionMethod]?.available === false
                        && method.id === (["softap", "ble"] as const).find((id) => onboarding.capabilities?.methods[id]?.available !== false)) ? 0 : -1}
                      disabled={
                        isBusy ||
                        listIsRefreshing ||
                        capability?.available === false
                      }
                      title={capabilityReason(method.id)}
                      onClick={() =>
                        void selectWifiProvisionMethod(method.id)
                      }
                    >
                      <strong className="truncate text-sm">
                        {method.label}
                      </strong>
                      {capability?.available === false && (
                        <span className="mt-1 text-[11px] font-semibold text-warning">
                          {capabilityReason(method.id)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            <article className="flex items-center gap-3 rounded-xl border border-primary/25 bg-primary/[0.04] p-4">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary">
                <AppIcon name="wifi" className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <span className="block text-xs font-bold text-base-content/50">
                  {t("connection.currentWifi")}
                </span>
                <strong className="mt-0.5 block truncate text-base">
                  {props.isWifiNetworkLoading
                    ? t("connection.currentWifiDetecting")
                    : props.currentWifiNetwork?.ssid ??
                      t("connection.currentWifiUnavailable")}
                </strong>
              </div>
            </article>
          </>
        )}

        <div className="flex items-center justify-between gap-3">
          <h3 className="m-0 text-sm font-extrabold">
            {t("connection.selectDevice")}
          </h3>
          <button
            className={`btn btn-primary btn-sm gap-2${
              listIsRefreshing ? " liquid-scan-pending" : ""
            }`}
            type="button"
            disabled={listIsRefreshing || isBusy}
            aria-busy={listIsRefreshing}
            onClick={() =>
              props.connectionKind === "wifi" &&
              wifiProvisionMethod === "softap"
                ? void scanSoftAp()
                : props.onRefresh()
            }
          >
            {listIsRefreshing ? (
              <span className="loading loading-spinner loading-xs" />
            ) : (
              <AppIcon name="search" className="size-4" />
            )}
            {listIsRefreshing
              ? t("connection.scanning")
              : t("connection.scan")}
          </button>
        </div>

        {visibleDevices.length === 0 ? (
          <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-base-300 bg-base-200 text-base-content/35">
            <AppIcon
              name={
                props.connectionKind === "wifi"
                  ? "wifi"
                  : "bluetooth"
              }
              className="size-10"
            />
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {visibleDevices.map((device) => {
              const presentation = identifyDevice(
                device.advertisedName,
                locale,
              );
              return (
                <div
                  key={device.peripheralId}
                  className="flex items-center gap-1 rounded-xl border border-base-300 bg-base-100 p-2 transition-colors hover:border-primary/40"
                >
                  <button
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left disabled:cursor-not-allowed disabled:opacity-55"
                    type="button"
                    disabled={isBusy || methodCapability?.available === false}
                    onClick={(event) => { pairingTrigger.current = event.currentTarget; void selectDevice(device); }}
                  >
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <DeviceTypeIcon type={presentation.type} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <strong className="block truncate text-sm">
                          {device.alias ??
                            presentation.displayName}
                        </strong>
                        {device.trusted && (
                          <span className="badge badge-success badge-soft badge-xs shrink-0">
                            {t("connection.trusted")}
                          </span>
                        )}
                      </span>
                      <span className="block truncate text-xs text-base-content/40">
                        {device.advertisedName}
                      </span>
                    </span>
                    <SignalIndicator rssi={device.rssi} />
                  </button>
                  {device.trusted && (
                    <button
                      className="btn btn-ghost btn-sm btn-square shrink-0 text-error hover:bg-error/10"
                      type="button"
                      disabled={isBusy}
                      aria-label={t("device.forget")}
                      title={t("device.forget")}
                      onClick={() => props.onRequestForget(device)}
                    >
                      <AppIcon name="trash" className="size-5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>}

      {(pendingDevice || pendingLanDevice) &&
        onboarding.phase !== "waitingForNetworkRestore" &&
        typeof document !== "undefined" &&
        createPortal(
          <DesktopDialog
            returnFocus={pairingTrigger}
            label={pendingLanDevice ? t("connection.wifiLanPairingTitle") : props.connectionKind === "wifi" ? t("connection.wifiPairConnect") : t("connection.bluetoothPairConnect")}
            onDismiss={closePairingDialog}
            dismissDisabled={isBusy}
          >
            <form
              className="modal-box grid max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] max-w-none gap-4 overflow-y-auto p-5 sm:p-6"
              onSubmit={(event) => {
                event.preventDefault();
                void connectPendingDevice();
              }}
            >
              <div>
                <h3
                  id="device-pairing-title"
                  className="m-0 text-lg font-extrabold"
                >
                  {pendingLanDevice
                    ? t("connection.wifiLanPairingTitle")
                    : props.connectionKind === "wifi" &&
                  wifiProvisionMethod === "softap"
                    ? t("connection.wifiSoftApTitle")
                    : props.connectionKind === "wifi"
                      ? t("connection.wifiPairingTitle")
                      : t("connection.bluetoothPairingTitle")}
                </h3>
                <p className="m-0 mt-1 truncate text-sm font-semibold text-base-content/60">
                  {pendingLanDevice?.alias ??
                    (pendingLanDevice
                      ? identifyDevice(
                          pendingLanDevice.advertisedName,
                          locale,
                          pendingLanDevice.profileId,
                        ).displayName
                      : undefined) ??
                    pendingDevice?.alias ??
                    pendingDevice?.advertisedName}
                </p>
              </div>
              {unavailableInterfaceNotice && (
                <div
                  className="alert alert-warning py-3 text-sm font-semibold"
                  role="status"
                >
                  <span className="min-w-0 flex-1">
                    {unavailableInterfaceNotice}
                  </span>
                </div>
              )}
              {connectionError && (
                <div
                  className="alert alert-error py-3 text-sm font-semibold"
                  role="alert"
                >
                  <span className="min-w-0 flex-1">{connectionError}</span>
                </div>
              )}
              {isBusy && (
                <div
                  className="alert alert-info gap-3 py-3 text-sm font-semibold"
                  role="status"
                  aria-live="polite"
                >
                  <span className="loading loading-spinner loading-sm shrink-0" />
                  {progressText()}
                </div>
              )}
              <div className="grid gap-4">
                {aliasRequired && (
                  <label className="grid gap-1.5">
                    <span className="text-xs font-bold text-base-content/55">
                      {t("connection.deviceAlias")}
                    </span>
                    <input
                      className={inputBase}
                      value={aliasDraft}
                      maxLength={64}
                      autoFocus
                      disabled={isBusy}
                      onChange={(event) => setAliasDraft(event.target.value)}
                    />
                  </label>
                )}
                <label className="grid gap-1.5">
                  <span className="text-xs font-bold text-base-content/55">
                    {t("connection.bluetoothPairingPin")}
                  </span>
                  <input
                    className={inputBase}
                    value={pairingPinDraft}
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus={!aliasRequired}
                    disabled={isBusy}
                    onChange={(event) =>
                      setPairingPinDraft(event.target.value)
                    }
                  />
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl bg-base-200/70 px-3.5 py-3">
                  <input
                    className="checkbox checkbox-primary checkbox-sm mt-0.5"
                    type="checkbox"
                    checked={rememberTrust}
                    disabled={isBusy}
                    onChange={(event) => setRememberTrust(event.target.checked)}
                  />
                  <span className="grid gap-0.5">
                    <span className="text-sm font-bold text-base-content">
                      {t("connection.trustDevice")}
                    </span>
                    <span className="text-xs leading-5 text-base-content/55">
                      {t("connection.trustDeviceHint")}
                    </span>
                  </span>
                </label>
              </div>
              <div className="modal-action mt-0">
                <button
                  className="btn btn-ghost"
                  type="button"
                  disabled={isBusy}
                  onClick={closePairingDialog}
                >
                  {t("connection.cancel")}
                </button>
                <button
                  className="btn btn-primary"
                  type="submit"
                  aria-busy={isBusy}
                  disabled={
                    isBusy ||
                    (aliasRequired && aliasDraft.trim().length === 0) ||
                    (props.connectionKind === "wifi" &&
                      !pendingLanDevice &&
                      wifiProvisionMethod === "softap" &&
                      !props.currentWifiNetwork?.ssid)
                  }
                >
                  {isBusy && (
                    <span className="loading loading-spinner loading-sm" />
                  )}
                  {!pendingLanDevice &&
                  props.connectionKind === "wifi" &&
                  wifiProvisionMethod === "softap"
                    ? t("connection.wifiSoftApConnect")
                    : props.connectionKind === "wifi"
                      ? t("connection.wifiPairConnect")
                      : t("connection.bluetoothPairConnect")}
                </button>
              </div>
            </form>
            <button
              className="modal-backdrop cursor-default"
              type="button"
              disabled={isBusy}
              aria-label={t("connection.close")}
              onClick={closePairingDialog}
            />
          </DesktopDialog>,
          document.querySelector(".app-shell") ?? document.body,
        )}
    </section>
  );
}
