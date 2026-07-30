import { useState } from "react";
import { createPortal } from "react-dom";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { useI18n } from "$lib/i18n-react";
import { inputBase } from "$lib/ui";
import type {
  BleDevice,
  ConnectionKind,
  CurrentWifiNetwork,
} from "$lib/types";
import { identifyDevice } from "$lib/device-identification";
import {
  isWifiProvisionMethodImplemented,
  type WifiProvisionMethod,
} from "$lib/wifi-provisioning";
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
  onKindChange: (kind: ConnectionKind) => void;
  onConnectWifiDevice: (
    device: BleDevice,
    alias: string,
    pairingPin?: string,
  ) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onConnectBluetooth: (
    device: BleDevice,
    alias: string,
    pairingPin?: string,
  ) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onRequestForget: (device: BleDevice) => void;
  onRefresh: () => void;
  onClose: () => void;
};

export default function ConnectionPage(props: Props) {
  const { locale, t } = useI18n();
  const [pairingPinDraft, setPairingPinDraft] = useState("");
  const [wifiProvisionMethod, setWifiProvisionMethod] =
    useState<WifiProvisionMethod>("ble");
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(
    props.initialPairingDevice ?? null,
  );
  const isBusy = props.isConnecting || props.isWifiProvisioning;
  const wifiUnavailable =
    props.connectionKind === "wifi" &&
    (!isWifiProvisionMethodImplemented(wifiProvisionMethod) ||
      (!props.currentWifiNetwork && !props.isWifiNetworkLoading));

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

  async function connectPendingDevice() {
    if (!pendingDevice || !/^\d{6}$/.test(pairingPinDraft)) return;
    const alias = pendingDevice.alias ?? pendingDevice.advertisedName;
    const result = await connector()(pendingDevice, alias, pairingPinDraft);
    if (result === "connected") closePairingDialog();
  }

  return (
    <section>
      <header className="flex items-center justify-between border-b border-base-300 px-5 py-4">
        <h2 className="m-0 text-lg font-extrabold">{t("overview.addDevice")}</h2>
        <button
          className="btn btn-ghost btn-sm btn-square"
          type="button"
          disabled={isBusy}
          aria-label={t("connection.close")}
          onClick={props.onClose}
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

      {props.connectionError && (
        <div className="alert alert-error mx-5 mt-4 text-sm font-semibold" role="alert">
          {props.connectionError}
        </div>
      )}
      {isBusy && (
        <div
          className="alert alert-info mx-5 mt-4 gap-3 text-sm font-semibold"
          role="status"
          aria-live="polite"
        >
          <span className="loading loading-spinner loading-sm shrink-0" />
          {props.connectionKind === "bluetooth"
            ? t("connection.bluetoothProgress")
            : t("connection.wifiPairingProgress")}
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
                      id: "ble",
                      label: t("connection.wifiProvisionBle"),
                      detail: t("connection.wifiProvisionBleDescription"),
                    },
                    {
                      id: "softap",
                      label: t("connection.wifiProvisionSoftAp"),
                      detail: t("connection.wifiProvisionPending"),
                    },
                    {
                      id: "smartconfig",
                      label: t("connection.wifiProvisionSmartConfig"),
                      detail: t("connection.wifiProvisionPending"),
                    },
                  ] as const
                ).map((method) => {
                  const implemented = isWifiProvisionMethodImplemented(method.id);
                  const selected = wifiProvisionMethod === method.id;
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
                      disabled={isBusy || !implemented}
                      onClick={() => setWifiProvisionMethod(method.id)}
                    >
                      <strong className="truncate text-sm">{method.label}</strong>
                      <span className="text-[11px] leading-4 text-base-content/45">
                        {method.detail}
                      </span>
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
                    : props.currentWifiNetwork?.ssid ?? t("connection.currentWifiUnavailable")}
                </strong>
                <p className="m-0 mt-1 text-xs text-base-content/50">
                  {t("connection.currentWifiDescription")}
                </p>
              </div>
            </article>
          </>
        )}

        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="m-0 text-sm font-extrabold">{t("connection.selectDevice")}</h3>
            <p className="m-0 mt-1 text-xs text-base-content/45">
              {props.connectionKind === "wifi"
                ? t("connection.wifiSelectDeviceDescription")
                : t("connection.bluetoothSelectDeviceDescription")}
            </p>
          </div>
          <button
            className="btn btn-primary btn-sm gap-2"
            type="button"
            disabled={props.isRefreshing || isBusy}
            onClick={props.onRefresh}
          >
            <AppIcon name="search" className="size-4" />
            {props.isRefreshing ? t("connection.scanning") : t("connection.scan")}
          </button>
        </div>

        {props.devices.length === 0 ? (
          <div className="grid min-h-48 place-items-center rounded-xl border border-dashed border-base-300 text-base-content/35">
            <AppIcon
              name={props.connectionKind === "wifi" ? "wifi" : "bluetooth"}
              className="size-10"
            />
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {props.devices.map((device) => {
              const presentation = identifyDevice(device.advertisedName, locale);
              return (
                <div
                  key={device.peripheralId}
                  className="flex items-center gap-1 rounded-xl border border-base-300 bg-base-100 p-2 transition-colors hover:border-primary/40"
                >
                  <button
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 text-left disabled:cursor-not-allowed disabled:opacity-55"
                    type="button"
                    disabled={isBusy || wifiUnavailable}
                    onClick={() => void selectDevice(device)}
                  >
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <DeviceTypeIcon type={presentation.type} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <strong className="block truncate text-sm">
                          {presentation.displayName}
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
                <h3 id="device-pairing-title" className="m-0 text-lg font-extrabold">
                  {props.connectionKind === "wifi"
                    ? t("connection.wifiPairingTitle")
                    : t("connection.bluetoothPairingTitle")}
                </h3>
                <p className="m-0 mt-1 truncate text-sm font-semibold text-base-content/60">
                  {pendingDevice.alias ?? pendingDevice.advertisedName}
                </p>
                <p className="m-0 mt-1 text-sm text-base-content/55">
                  {props.connectionKind === "wifi"
                    ? t("connection.wifiPairingDescription")
                    : t("connection.bluetoothPairingDescription")}
                </p>
              </div>
              {props.connectionError && (
                <div className="alert alert-error py-3 text-sm font-semibold" role="alert">
                  {props.connectionError}
                </div>
              )}
              {isBusy && (
                <div
                  className="alert alert-info gap-3 py-3 text-sm font-semibold"
                  role="status"
                  aria-live="polite"
                >
                  <span className="loading loading-spinner loading-sm shrink-0" />
                  {props.connectionKind === "wifi"
                    ? t("connection.wifiPairingProgress")
                    : t("connection.bluetoothProgress")}
                </div>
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
                  maxLength={6}
                  pattern="[0-9]{6}"
                  autoFocus
                  disabled={isBusy}
                  placeholder={t("connection.bluetoothPairingPlaceholder")}
                  onChange={(event) =>
                    setPairingPinDraft(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                />
              </label>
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
                  disabled={isBusy || !/^\d{6}$/.test(pairingPinDraft)}
                >
                  {isBusy && <span className="loading loading-spinner loading-sm" />}
                  {props.connectionKind === "wifi"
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
}
