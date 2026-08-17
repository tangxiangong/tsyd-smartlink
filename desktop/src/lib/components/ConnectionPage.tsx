import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { save } from "@tauri-apps/plugin-dialog";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { disconnectBleDevice } from "$lib/ble-client";
import { identifyDevice } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import { exportDiagnosticLogs } from "$lib/tauri-commands";
import { scanLanWifiDevices } from "$lib/wifi-client";
import type {
  BleDevice,
  ConnectionKind,
  CurrentWifiNetwork,
  LanWifiDevice,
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
    alias: string,
    pairingPin: string,
  ) => boolean | Promise<boolean>;
  onConnectLanWifi: (
    device: LanWifiDevice,
    alias: string,
    pairingPin: string,
  ) => boolean | Promise<boolean>;
  onConnectTrustedWifi: (deviceId: string) => boolean | Promise<boolean>;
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
  const [aliasDraft, setAliasDraft] = useState("");
  const [softApSsidDraft, setSoftApSsidDraft] = useState("");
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
  const [pendingLanDevice, setPendingLanDevice] =
    useState<LanWifiDevice | null>(null);
  const [lanDevices, setLanDevices] = useState<LanWifiDevice[]>([]);
  const [isScanningLan, setIsScanningLan] = useState(false);
  const [lanScanError, setLanScanError] = useState("");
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
      alias:
        device.productSuffix === ""
          ? t("connection.wifiSoftApUnnumbered")
          : device.displayName,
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
  const [diagnosticExportState, setDiagnosticExportState] = useState<"idle" | "exporting" | "done" | "failed">("idle");

  async function exportDiagnostics() {
    setDiagnosticExportState("exporting");
    try {
      const path = await save({
        title: t("about.exportDiagnostics"),
        defaultPath: `SmartLink-diagnostics-${new Date().toISOString().slice(0, 10)}.log`,
        filters: [{ name: "SmartLink diagnostics", extensions: ["log"] }],
      });
      if (!path) {
        setDiagnosticExportState("idle");
        return;
      }
      await exportDiagnosticLogs(path);
      setDiagnosticExportState("done");
    } catch (error) {
      console.error("Unable to export SmartLink diagnostics", error);
      setDiagnosticExportState("failed");
    }
  }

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
      case "broadcastIsolated":
        return t("connection.wifiOnboardingBroadcastIsolated");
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
      case "bssidUnavailable":
        return t("connection.wifiOnboardingBssidUnavailable");
      case "softApJoinFailed":
        return t("connection.wifiOnboardingSoftApJoinFailed");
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
    setPendingLanDevice(null);
    setPendingDevice(device);
    setAliasDraft(device.alias ?? device.advertisedName);
    setPairingPinDraft("");
  }

  function openLanPairingDialog(device: LanWifiDevice) {
    setPendingDevice(null);
    setPendingLanDevice(device);
    setAliasDraft(device.alias ?? device.advertisedName);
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
      setSoftApSsidDraft(softApDevice.ssid);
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
    setPendingLanDevice(null);
    setAliasDraft("");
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
      aliasDraft.trim() || result.deviceDisplayName,
      pairingPinDraft,
    );
    if (!connected) {
      throw new Error("telemetry connection failed");
    }
  }

  async function connectPendingDevice() {
    if (pendingLanDevice) {
      if (!/^\d{6}$/.test(pairingPinDraft) || aliasDraft.trim().length === 0) return;
      const connected = await props.onConnectLanWifi(
        pendingLanDevice,
        aliasDraft.trim(),
        pairingPinDraft,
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
    if (!/^\d{6}$/.test(pairingPinDraft)) return;
    const alias =
      props.connectionKind === "wifi"
        ? aliasDraft.trim()
        : pendingDevice.alias ?? pendingDevice.advertisedName;
    if (props.connectionKind === "wifi" && alias.length === 0) return;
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
      aliasDraft.trim().length === 0 ||
      !/^\d{6}$/.test(pairingPinDraft) ||
      targetSsidDraft.length === 0 ||
      smartConfigTimeoutSeconds === null
    ) {
      return;
    }
    await controller.start(
      {
        method: "smartconfig",
        pairingPin: pairingPinDraft,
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
      !/^TS-[A-Za-z0-9-]+-SETUP$/.test(softApSsidDraft) ||
      aliasDraft.trim().length === 0 ||
      !/^\d{6}$/.test(pairingPinDraft)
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
      setLanScanError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsScanningLan(false);
    }
  }

  async function selectLanDevice(device: LanWifiDevice) {
    props.onConnectionFlowReset();
    if (device.trusted) {
      const connected = await props.onConnectTrustedWifi(device.deviceId);
      if (!connected) openLanPairingDialog(device);
      return;
    }
    openLanPairingDialog(device);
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
          <span className="min-w-0 flex-1">{connectionError}</span>
          <button
            className="btn btn-sm shrink-0"
            type="button"
            disabled={diagnosticExportState === "exporting"}
            onClick={() => void exportDiagnostics()}
          >
            {diagnosticExportState === "done" ? t("about.exportDiagnosticsDone") : t("about.exportDiagnostics")}
          </button>
        </div>
      )}
      {onboarding.phase === "waitingForNetworkRestore" && (
        <div className="alert alert-warning mx-5 mt-4 items-start text-sm">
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

      <div className="grid gap-4 p-5">
        {props.connectionKind === "wifi" && (
          <>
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
                  className="btn btn-primary btn-sm gap-2"
                  type="button"
                  disabled={isBusy || isScanningLan}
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
                  {lanDevices.map((device) => (
                    <button
                      key={device.deviceId}
                      className="flex min-w-0 items-center gap-3 rounded-xl border border-base-300 p-3 text-left transition-colors hover:border-primary/50 disabled:opacity-50"
                      type="button"
                      disabled={isBusy || isScanningLan}
                      onClick={() => void selectLanDevice(device)}
                    >
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                        <AppIcon name="wifi" className="size-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <strong className="truncate text-sm">
                            {device.alias ?? device.advertisedName}
                          </strong>
                          {device.trusted && (
                            <span className="badge badge-success badge-soft badge-xs shrink-0">
                              {t("connection.trusted")}
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-base-content/45">
                          {device.productNumber ?? device.endpoint}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div className="divider my-0 text-xs font-bold text-base-content/40">
              {t("connection.wifiProvisionNewDevice")}
            </div>
            <section className="grid gap-2" aria-label="WiFi">
              <div className="grid grid-cols-3 gap-2" role="radiogroup">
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
                    {
                      id: "smartconfig",
                      label: t("connection.wifiProvisionSmartConfig"),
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

        {(props.connectionKind === "bluetooth" ||
          (props.connectionKind === "wifi" &&
            wifiProvisionMethod !== "smartconfig")) && (
          <>
            <div className="flex items-center justify-between gap-3">
              <h3 className="m-0 text-sm font-extrabold">
                {t("connection.selectDevice")}
              </h3>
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
          wifiProvisionMethod === "smartconfig" && (
            <section className="grid gap-3 rounded-xl border border-base-300 bg-base-100 p-4">
              <h3 className="m-0 text-sm font-extrabold">
                {t("connection.wifiSmartConfigTitle")}
              </h3>
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">
                  {t("connection.deviceAlias")}
                </span>
                <input
                  className={inputBase}
                  value={aliasDraft}
                  maxLength={64}
                  disabled={isBusy}
                  onChange={(event) => setAliasDraft(event.target.value)}
                />
              </label>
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
                  disabled={isBusy}
                  onChange={(event) =>
                    setPairingPinDraft(
                      event.target.value.replace(/\D/g, "").slice(0, 6),
                    )
                  }
                />
              </label>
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
                  aliasDraft.trim().length === 0 ||
                  !/^\d{6}$/.test(pairingPinDraft) ||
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

      {(pendingDevice || pendingLanDevice) &&
        onboarding.phase !== "waitingForNetworkRestore" &&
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
                    pendingLanDevice?.advertisedName ??
                    pendingDevice?.alias ??
                    pendingDevice?.advertisedName}
                </p>
              </div>
              {connectionError && (
                <div
                  className="alert alert-error py-3 text-sm font-semibold"
                  role="alert"
                >
                  <span className="min-w-0 flex-1">{connectionError}</span>
                  <button
                    className="btn btn-sm shrink-0"
                    type="button"
                    disabled={diagnosticExportState === "exporting"}
                    onClick={() => void exportDiagnostics()}
                  >
                    {diagnosticExportState === "done" ? t("about.exportDiagnosticsDone") : t("about.exportDiagnostics")}
                  </button>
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
              {props.connectionKind === "wifi" ? (
                <div className="grid gap-4">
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
                      disabled={isBusy}
                      onChange={(event) =>
                        setPairingPinDraft(
                          event.target.value.replace(/\D/g, "").slice(0, 6),
                        )
                      }
                    />
                  </label>
                </div>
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
                    (props.connectionKind === "wifi"
                      ? aliasDraft.trim().length === 0 ||
                        !/^\d{6}$/.test(pairingPinDraft) ||
                        (!pendingLanDevice &&
                          wifiProvisionMethod === "softap" &&
                          targetSsidDraft.length === 0)
                      : !/^\d{6}$/.test(pairingPinDraft))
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
