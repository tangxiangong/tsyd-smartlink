import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { disconnectBleDevice } from "$lib/ble-client";
import { identifyDevice } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import type {
  BleDevice,
  ConnectionKind,
  CurrentWifiNetwork,
} from "$lib/types";
import { inputBase } from "$lib/ui";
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
import AppIcon from "./AppIcon";
import DeviceTypeIcon from "./DeviceTypeIcon";
import SignalIndicator from "./SignalIndicator";

type Props = {
  initialPairingDevice?: BleDevice | null;
  connectionKind: ConnectionKind;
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
  ) => boolean | Promise<boolean>;
  onConnectBluetooth: (
    device: BleDevice,
    alias: string,
    pairingPin?: string,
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

function parseSmartConfigTimeout(value: string): number | null {
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds >= 30 && seconds <= 120
    ? seconds
    : null;
}

export default function ConnectionPage(props: Props) {
  const { locale, t } = useI18n();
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
  const [productSuffixDraft, setProductSuffixDraft] = useState("");
  const [targetSsidDraft, setTargetSsidDraft] = useState(
    props.currentWifiNetwork?.ssid ?? "",
  );
  const [targetPasswordDraft, setTargetPasswordDraft] = useState("");
  const [targetOpenNetwork, setTargetOpenNetwork] = useState(false);
  const [bssidDraft, setBssidDraft] = useState("");
  const [interfaceIdDraft, setInterfaceIdDraft] = useState("");
  const [timeoutSecondsDraft, setTimeoutSecondsDraft] = useState("120");
  const smartConfigTimeoutSeconds = parseSmartConfigTimeout(
    timeoutSecondsDraft,
  );
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(
    props.initialPairingDevice ?? null,
  );
  const preparedRef = useRef(false);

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
    if (
      targetSsidDraft.length === 0 &&
      props.currentWifiNetwork?.ssid
    ) {
      setTargetSsidDraft(props.currentWifiNetwork.ssid);
    }
  }, [props.currentWifiNetwork?.ssid, targetSsidDraft.length]);

  useEffect(() => {
    if (props.connectionKind !== "wifi" || preparedRef.current) {
      return;
    }
    preparedRef.current = true;
    void controller.prepare();
  }, [controller, props.connectionKind]);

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
      alias: device.displayName,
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
  const localError = onboarding.error
    ? onboardingErrorText(onboarding.error.code)
    : "";
  const connectionError = props.connectionError || localError;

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
      case "broadcastIsolated":
        return t("connection.wifiOnboardingBroadcastIsolated");
      case "deviceNotReceived":
        return t("connection.wifiOnboardingDeviceNotReceived");
      case "wifiCredentialsRejected":
        return t("connection.wifiOnboardingCredentialsRejected");
      case "hostWifiCredentialsUnavailable":
        return t("connection.wifiOnboardingHostCredentialsUnavailable");
      case "bssidUnavailable":
        return t("connection.wifiOnboardingBssidUnavailable");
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
      case "noActiveIpv4Interface":
        return t("connection.wifiCapabilityInterfaceUnavailable");
      case "softApRouteConflict":
        return t("connection.wifiCapabilityRouteConflict");
      default:
        return "";
    }
  }

  function progressText() {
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
        return wifiProvisionMethod === "softap"
          ? t("connection.wifiSoftApProgress")
          : t("connection.wifiSmartConfigProgress");
    }
  }

  function connector() {
    return props.connectionKind === "wifi"
      ? props.onConnectWifiDevice
      : props.onConnectBluetooth;
  }

  function openPairingDialog(device: BleDevice) {
    setPendingDevice(device);
    setPairingPinDraft("");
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
      setProductSuffixDraft(softApDevice.productSuffix);
      openPairingDialog(device);
      return;
    }
    if (!device.trusted) {
      openPairingDialog(device);
      return;
    }

    const alias = device.alias ?? device.advertisedName;
    const result = await connector()(device, alias);
    if (result === "pairing-required") openPairingDialog(device);
  }

  function closePairingDialog() {
    if (isBusy) return;
    setPendingDevice(null);
    setPairingPinDraft("");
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
    );
    if (!connected) {
      throw new Error("telemetry connection failed");
    }
  }

  async function connectPendingDevice() {
    if (!pendingDevice) return;
    if (
      props.connectionKind === "wifi" &&
      wifiProvisionMethod === "softap"
    ) {
      const result = await startSoftAp();
      if (result) closePairingDialog();
      return;
    }
    if (!/^\d{6}$/.test(pairingPinDraft)) return;
    const alias = pendingDevice.alias ?? pendingDevice.advertisedName;
    if (
      props.connectionKind === "wifi" &&
      wifiProvisionMethod === "ble"
    ) {
      const connected = await controller.startBle(
        {
          method: "ble",
          peripheralId: pendingDevice.peripheralId,
          deviceDisplayName: alias,
        },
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
    const result = await connector()(
      pendingDevice,
      alias,
      pairingPinDraft,
    );
    if (result === "connected") closePairingDialog();
  }

  async function startSmartConfig() {
    if (
      targetSsidDraft.length === 0 ||
      smartConfigTimeoutSeconds === null
    ) {
      return;
    }
    await controller.start(
      {
        method: "smartconfig",
        targetSsid: targetSsidDraft,
        targetPassword: targetOpenNetwork ? "" : targetPasswordDraft,
        targetOpenNetwork,
        bssid: bssidDraft.trim() || undefined,
        interfaceId: interfaceIdDraft || undefined,
        timeoutSeconds: smartConfigTimeoutSeconds,
      },
      connectTelemetry,
    );
  }

  async function startSoftAp() {
    if (
      !/^\d{8}$/.test(productSuffixDraft) ||
      targetSsidDraft.length === 0
    ) {
      return null;
    }
    return controller.start(
      {
        method: "softap",
        productSuffix: productSuffixDraft,
        targetSsid: targetSsidDraft,
        targetPassword: targetOpenNetwork ? "" : targetPasswordDraft,
        targetOpenNetwork,
      },
      connectTelemetry,
    );
  }

  async function scanSoftAp() {
    await controller.scanSoftAp();
  }

  async function selectWifiProvisionMethod(
    method: WifiOnboardingMethod,
  ) {
    props.onConnectionFlowReset();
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
    <section>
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

      <div className="grid grid-cols-2 border-b border-base-300 bg-base-200/45 p-1.5">
        <button
          className={`btn border-0 shadow-none ${props.connectionKind === "bluetooth" ? "bg-base-100 text-primary" : "btn-ghost"}`}
          type="button"
          disabled={isBusy}
          onClick={() => props.onKindChange("bluetooth")}
        >
          <AppIcon name="bluetooth" className="size-5" />
          {t("status.bluetooth")}
        </button>
        <button
          className={`btn border-0 shadow-none ${props.connectionKind === "wifi" ? "bg-base-100 text-primary" : "btn-ghost"}`}
          type="button"
          disabled={isBusy}
          onClick={() => props.onKindChange("wifi")}
        >
          <AppIcon name="wifi" className="size-5" />
          WiFi
        </button>
      </div>

      {connectionError && (
        <div
          className="alert alert-error mx-5 mt-4 text-sm font-semibold"
          role="alert"
        >
          {connectionError}
        </div>
      )}
      {onboarding.phase === "waitingForNetworkRestore" && (
        <div className="alert alert-warning mx-5 mt-4 items-start text-sm">
          <AppIcon name="wifi" className="mt-0.5 size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <strong className="block font-extrabold">
              {t("connection.wifiNetworkRestoreRequired")}
            </strong>
            <span className="mt-1 block text-xs opacity-70">
              {t("connection.wifiNetworkRestoreRequiredDescription")}
            </span>
          </div>
          <button
            className="btn btn-sm"
            type="button"
            onClick={() => void restoreOnboardingNetwork()}
          >
            {t("connection.wifiNetworkRestoreRetry")}
          </button>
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

      <div className="grid gap-4 p-5">
        {props.connectionKind === "wifi" && (
          <>
            <section
              className="grid gap-2"
              aria-labelledby="wifi-provision-method-title"
            >
              <div>
                <h3
                  id="wifi-provision-method-title"
                  className="m-0 text-sm font-extrabold"
                >
                  {t("connection.wifiProvisionMethod")}
                </h3>
                <p className="m-0 mt-1 text-xs text-base-content/45">
                  {t("connection.wifiProvisionMethodDescription")}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2" role="radiogroup">
                {(
                  [
                    {
                      id: "softap",
                      label: t("connection.wifiProvisionSoftAp"),
                      detail: t(
                        "connection.wifiProvisionSoftApDescription",
                      ),
                    },
                    {
                      id: "ble",
                      label: t("connection.wifiProvisionBle"),
                      detail: t(
                        "connection.wifiProvisionBleDescription",
                      ),
                    },
                    {
                      id: "smartconfig",
                      label: t("connection.wifiProvisionSmartConfig"),
                      detail: t(
                        "connection.wifiProvisionSmartConfigDescription",
                      ),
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
                      className={`grid min-w-0 gap-1 rounded-xl border p-3 text-left transition-colors ${
                        selected
                          ? "border-primary bg-primary/[0.06] text-primary"
                          : "border-base-300 bg-base-100 text-base-content/65"
                      } disabled:cursor-not-allowed disabled:opacity-45`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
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
                      <span className="text-[11px] leading-4 text-base-content/45">
                        {method.detail}
                      </span>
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

            {wifiProvisionMethod !== "softap" && (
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
                  <p className="m-0 mt-1 text-xs text-base-content/50">
                    {t("connection.currentWifiDescription")}
                  </p>
                </div>
              </article>
            )}
          </>
        )}

        {(props.connectionKind === "bluetooth" ||
          (props.connectionKind === "wifi" &&
            wifiProvisionMethod === "ble")) && (
          <>
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="m-0 text-sm font-extrabold">
                  {t("connection.selectDevice")}
                </h3>
                <p className="m-0 mt-1 text-xs text-base-content/45">
                  {props.connectionKind === "wifi"
                    ? wifiProvisionMethod === "softap"
                      ? t(
                          "connection.wifiSoftApSelectDeviceDescription",
                        )
                      : t("connection.wifiSelectDeviceDescription")
                    : t(
                        "connection.bluetoothSelectDeviceDescription",
                      )}
                </p>
              </div>
              <button
                className="btn btn-primary btn-sm gap-2"
                type="button"
                disabled={listIsRefreshing || isBusy}
                onClick={() =>
                  wifiProvisionMethod === "softap"
                    ? void scanSoftAp()
                    : props.onRefresh()
                }
              >
                <AppIcon name="search" className="size-4" />
                {listIsRefreshing
                  ? t("connection.scanning")
                  : t("connection.scan")}
              </button>
            </div>

            {visibleDevices.length === 0 ? (
              <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-base-300 text-base-content/35">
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
                        onClick={() => void selectDevice(device)}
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
          </>
        )}

        {props.connectionKind === "wifi" &&
          wifiProvisionMethod === "softap" && (
            <section className="grid gap-3 rounded-xl border border-base-300 bg-base-100 p-4">
              <div>
                <h3 className="m-0 text-sm font-extrabold">
                  {t("connection.wifiSoftApTitle")}
                </h3>
                <p className="m-0 mt-1 text-xs text-base-content/45">
                  {t("connection.wifiSoftApInstruction")}
                </p>
              </div>
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">
                  {t("connection.wifiProductSuffix")}
                </span>
                <input
                  className={inputBase}
                  value={productSuffixDraft}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  placeholder="12345678"
                  disabled={isBusy}
                  onChange={(event) =>
                    setProductSuffixDraft(
                      event.target.value.replace(/\D/g, "").slice(0, 8),
                    )
                  }
                />
                <span className="text-[11px] leading-4 text-base-content/45">
                  {t("connection.wifiProductSuffixHelp")}
                </span>
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">
                  {t("connection.wifiTargetSsid")}
                </span>
                <input
                  className={inputBase}
                  value={targetSsidDraft}
                  maxLength={20}
                  autoComplete="off"
                  disabled={isBusy}
                  onChange={(event) => setTargetSsidDraft(event.target.value)}
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">
                  {t("connection.wifiTargetPassword")}
                </span>
                <input
                  className={inputBase}
                  value={targetPasswordDraft}
                  type="password"
                  maxLength={32}
                  autoComplete="current-password"
                  disabled={isBusy || targetOpenNetwork}
                  onChange={(event) => setTargetPasswordDraft(event.target.value)}
                />
                <span className="text-[11px] leading-4 text-base-content/45">
                  {t("connection.wifiTargetPasswordHelp")}
                </span>
              </label>
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-base-300 bg-base-200/35 px-3 py-2.5">
                <input
                  className="checkbox checkbox-sm checkbox-primary"
                  type="checkbox"
                  checked={targetOpenNetwork}
                  disabled={isBusy}
                  onChange={(event) => setTargetOpenNetwork(event.target.checked)}
                />
                <span className="text-xs font-bold text-base-content/65">
                  {t("connection.wifiOpenNetwork")}
                </span>
              </label>
              <button
                className="btn btn-primary justify-self-end"
                type="button"
                disabled={
                  isBusy ||
                  methodCapability?.available === false ||
                  !/^\d{8}$/.test(productSuffixDraft) ||
                  targetSsidDraft.length === 0
                }
                onClick={() => void startSoftAp()}
              >
                {t("connection.wifiSoftApConnect")}
              </button>
            </section>
          )}

        {props.connectionKind === "wifi" &&
          wifiProvisionMethod === "smartconfig" && (
            <section className="grid gap-3 rounded-xl border border-base-300 bg-base-100 p-4">
              <div>
                <h3 className="m-0 text-sm font-extrabold">
                  {t("connection.wifiSmartConfigTitle")}
                </h3>
                <p className="m-0 mt-1 text-xs text-base-content/45">
                  {t("connection.wifiSmartConfigDescription")}
                </p>
              </div>
              <WifiCredentialFields
                targetSsid={targetSsidDraft}
                targetPassword={targetPasswordDraft}
                targetOpenNetwork={targetOpenNetwork}
                disabled={isBusy}
                onTargetSsidChange={setTargetSsidDraft}
                onTargetPasswordChange={setTargetPasswordDraft}
                onTargetOpenNetworkChange={setTargetOpenNetwork}
              />
              <details className="rounded-xl border border-base-300 bg-base-200/35">
                <summary className="cursor-pointer px-4 py-3 text-xs font-bold text-base-content/60">
                  {t("connection.wifiAdvancedSettings")}
                </summary>
                <div className="grid gap-3 border-t border-base-300 p-4">
                  {onboarding.capabilities &&
                    onboarding.capabilities.smartconfigInterfaces.length >
                      0 && (
                      <label className="grid gap-1.5">
                        <span className="text-xs font-bold text-base-content/55">
                          {t("connection.wifiSendingInterface")}
                        </span>
                        <select
                          className={inputBase}
                          value={interfaceIdDraft}
                          disabled={isBusy}
                          onChange={(event) =>
                            setInterfaceIdDraft(event.target.value)
                          }
                        >
                          <option value="">
                            {t("connection.wifiDefaultInterface")}
                          </option>
                          {onboarding.capabilities.smartconfigInterfaces.map(
                            (networkInterface) => (
                              <option
                                key={networkInterface.id}
                                value={networkInterface.id}
                              >
                                {networkInterface.name} ·{" "}
                                {networkInterface.ipv4}
                              </option>
                            ),
                          )}
                        </select>
                      </label>
                    )}
                  <label className="grid gap-1.5">
                    <span className="text-xs font-bold text-base-content/55">
                      {t("connection.wifiBssidOptional")}
                    </span>
                    <input
                      className={inputBase}
                      value={bssidDraft}
                      disabled={isBusy}
                      placeholder="AA:BB:CC:DD:EE:FF"
                      onChange={(event) =>
                        setBssidDraft(event.target.value)
                      }
                    />
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-bold text-base-content/55">
                      {t("connection.wifiSmartConfigTimeout")}
                    </span>
                    <input
                      className={inputBase}
                      type="number"
                      min="30"
                      max="120"
                      value={timeoutSecondsDraft}
                      disabled={isBusy}
                      onChange={(event) =>
                        setTimeoutSecondsDraft(event.target.value)
                      }
                    />
                  </label>
                </div>
              </details>
              <button
                className="btn btn-primary justify-self-end"
                type="button"
                disabled={
                  isBusy ||
                  methodCapability?.available === false ||
                  targetSsidDraft.length === 0 ||
                  smartConfigTimeoutSeconds === null
                }
                onClick={() => void startSmartConfig()}
              >
                {t("connection.wifiSmartConfigStart")}
              </button>
            </section>
          )}
      </div>

      {pendingDevice &&
        typeof document !== "undefined" &&
        createPortal(
          <dialog
            className="modal modal-open"
            aria-labelledby="device-pairing-title"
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
                  {props.connectionKind === "wifi" &&
                  wifiProvisionMethod === "softap"
                    ? t("connection.wifiSoftApTitle")
                    : props.connectionKind === "wifi"
                      ? t("connection.wifiPairingTitle")
                      : t("connection.bluetoothPairingTitle")}
                </h3>
                <p className="m-0 mt-1 truncate text-sm font-semibold text-base-content/60">
                  {pendingDevice.alias ??
                    pendingDevice.advertisedName}
                </p>
                <p className="m-0 mt-1 text-sm text-base-content/55">
                  {props.connectionKind === "wifi" &&
                  wifiProvisionMethod === "softap"
                    ? t("connection.wifiSoftApInstruction")
                    : props.connectionKind === "wifi"
                      ? t("connection.wifiPairingDescription")
                      : t(
                          "connection.bluetoothPairingDescription",
                        )}
                </p>
              </div>
              {connectionError && (
                <div
                  className="alert alert-error py-3 text-sm font-semibold"
                  role="alert"
                >
                  {connectionError}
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
              {props.connectionKind === "wifi" &&
              wifiProvisionMethod === "softap" ? (
                <WifiCredentialFields
                  targetSsid={targetSsidDraft}
                  targetPassword={targetPasswordDraft}
                  targetOpenNetwork={targetOpenNetwork}
                  disabled={isBusy}
                  onTargetSsidChange={setTargetSsidDraft}
                  onTargetPasswordChange={setTargetPasswordDraft}
                  onTargetOpenNetworkChange={setTargetOpenNetwork}
                />
              ) : (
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
                    maxLength={6}
                    pattern="[0-9]{6}"
                    autoFocus
                    disabled={isBusy}
                    placeholder={t(
                      "connection.bluetoothPairingPlaceholder",
                    )}
                    onChange={(event) =>
                      setPairingPinDraft(
                        event.target.value
                          .replace(/\D/g, "")
                          .slice(0, 6),
                      )
                    }
                  />
                </label>
              )}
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
                  disabled={
                    isBusy ||
                    (props.connectionKind === "wifi" &&
                    wifiProvisionMethod === "softap"
                      ? targetSsidDraft.length === 0
                      : !/^\d{6}$/.test(pairingPinDraft))
                  }
                >
                  {isBusy && (
                    <span className="loading loading-spinner loading-sm" />
                  )}
                  {props.connectionKind === "wifi" &&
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
          </dialog>,
          document.body,
        )}
    </section>
  );

  function WifiCredentialFields({
    targetSsid,
    targetPassword,
    targetOpenNetwork,
    disabled,
    onTargetSsidChange,
    onTargetPasswordChange,
    onTargetOpenNetworkChange,
  }: {
    targetSsid: string;
    targetPassword: string;
    targetOpenNetwork: boolean;
    disabled: boolean;
    onTargetSsidChange: (value: string) => void;
    onTargetPasswordChange: (value: string) => void;
    onTargetOpenNetworkChange: (value: boolean) => void;
  }) {
    return (
      <>
        <label className="grid gap-1.5">
          <span className="text-xs font-bold text-base-content/55">
            {t("connection.wifiTargetSsid")}
          </span>
          <input
            className={inputBase}
            value={targetSsid}
            maxLength={20}
            autoComplete="off"
            disabled={disabled}
            onChange={(event) =>
              onTargetSsidChange(event.target.value)
            }
          />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs font-bold text-base-content/55">
            {t("connection.wifiTargetPassword")}
          </span>
          <input
            className={inputBase}
            value={targetPassword}
            type="password"
            maxLength={32}
            autoComplete="current-password"
            disabled={disabled || targetOpenNetwork}
            onChange={(event) =>
              onTargetPasswordChange(event.target.value)
            }
          />
          <span className="text-[11px] leading-4 text-base-content/45">
            {t("connection.wifiTargetPasswordHelp")}
          </span>
        </label>
        <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-base-300 bg-base-200/35 px-3 py-2.5">
          <input
            className="checkbox checkbox-sm checkbox-primary"
            type="checkbox"
            checked={targetOpenNetwork}
            disabled={disabled}
            onChange={(event) => onTargetOpenNetworkChange(event.target.checked)}
          />
          <span className="text-xs font-bold text-base-content/65">
            {t("connection.wifiOpenNetwork")}
          </span>
        </label>
      </>
    );
  }
}
