import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { useI18n } from "$lib/i18n-react";
import { inputBase } from "$lib/ui";
import type { BleDevice, BleWifiNetwork, ConnectionKind, SignalStrength } from "$lib/types";
import AppIcon from "./AppIcon";

type Props = {
  connectionKind: ConnectionKind;
  devices: BleDevice[];
  isRefreshing: boolean;
  connectionError: string;
  wifiNetworks: BleWifiNetwork[];
  wifiProvisionAvailable: boolean;
  isWifiProvisioning: boolean;
  isConnecting: boolean;
  onKindChange: (kind: ConnectionKind) => void;
  onConnectWifi: (host: string, port: number) => boolean | Promise<boolean>;
  onProvisionWifi: (ssid: string, password: string) => void | Promise<void>;
  onConnectBluetooth: (device: BleDevice, alias: string, pairingPin?: string) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onRefresh: () => void;
  onClose: () => void;
};

function rssiSignal(rssi?: number): SignalStrength | "unknown" {
  if (rssi === undefined) return "unknown";
  if (rssi >= -65) return "strong";
  if (rssi >= -80) return "medium";
  return "weak";
}

function signalClass(signal: ReturnType<typeof rssiSignal>) {
  if (signal === "strong") return "badge-success";
  if (signal === "medium") return "badge-warning";
  if (signal === "weak") return "badge-error";
  return "badge-ghost";
}

export default function ConnectionPage(props: Props) {
  const { t } = useI18n();
  const [wifiHost, setWifiHost] = useState("192.168.4.1");
  const [wifiPort, setWifiPort] = useState("18080");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [aliasDraft, setAliasDraft] = useState("");
  const [pairingPinDraft, setPairingPinDraft] = useState("");
  const [pendingDevice, setPendingDevice] = useState<BleDevice | null>(null);
  const refreshDisabled =
    props.isRefreshing ||
    props.isWifiProvisioning ||
    props.isConnecting ||
    (props.connectionKind === "wifi" && !props.wifiProvisionAvailable);

  function openPairingDialog(device: BleDevice) {
    setPendingDevice(device);
    setAliasDraft(device.alias ?? device.advertisedName);
    setPairingPinDraft("");
  }

  async function selectBluetoothDevice(device: BleDevice) {
    if (!device.trusted) {
      openPairingDialog(device);
      return;
    }

    const alias = device.alias ?? device.advertisedName;
    const result = await props.onConnectBluetooth(device, alias);
    if (result === "pairing-required") openPairingDialog(device);
  }

  function closePairingDialog() {
    if (props.isConnecting) return;
    setPendingDevice(null);
    setAliasDraft("");
    setPairingPinDraft("");
  }

  async function connectBluetooth() {
    if (!pendingDevice) return;
    const alias = aliasDraft.trim() || pendingDevice.advertisedName;
    if (!/^\d{6}$/.test(pairingPinDraft)) return;
    const result = await props.onConnectBluetooth(pendingDevice, alias, pairingPinDraft);
    if (result === "connected") closePairingDialog();
  }

  function submitWifi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const port = Number.parseInt(wifiPort, 10);
    void props.onConnectWifi(wifiHost.trim(), Number.isFinite(port) ? port : 0);
  }

  function submitProvision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wifiSsid || props.isWifiProvisioning) return;
    void props.onProvisionWifi(wifiSsid, wifiPassword);
  }

  return (
    <section>
      <header className="flex items-center justify-between border-b border-base-300 px-5 py-4">
        <h2 className="m-0 text-lg font-extrabold">{t("overview.addDevice")}</h2>
        <button className="btn btn-ghost btn-sm btn-square" type="button" disabled={props.isConnecting} aria-label={t("connection.close")} onClick={props.onClose}><AppIcon name="close" className="size-5" /></button>
      </header>

      <div className="grid grid-cols-2 border-b border-base-300 bg-base-200/45 p-1.5">
        <button className={`btn border-0 shadow-none ${props.connectionKind === "bluetooth" ? "bg-base-100 text-primary" : "btn-ghost"}`} type="button" disabled={props.isConnecting} onClick={() => props.onKindChange("bluetooth")}><AppIcon name="bluetooth" className="size-5" />{t("status.bluetooth")}</button>
        <button className={`btn border-0 shadow-none ${props.connectionKind === "wifi" ? "bg-base-100 text-primary" : "btn-ghost"}`} type="button" disabled={props.isConnecting} onClick={() => props.onKindChange("wifi")}><AppIcon name="wifi" className="size-5" />WiFi</button>
      </div>

      {props.connectionError && <div className="alert alert-error mx-5 mt-4 text-sm font-semibold" role="alert">{props.connectionError}</div>}
      {props.isConnecting && (
        <div className="alert alert-info mx-5 mt-4 gap-3 text-sm font-semibold" role="status" aria-live="polite">
          <span className="loading loading-spinner loading-sm shrink-0" />
          {props.connectionKind === "bluetooth" ? t("connection.bluetoothProgress") : t("connection.wifiProgress")}
        </div>
      )}

      {props.connectionKind === "wifi" ? (
        <div className="grid gap-4 p-5">
          <form className="grid gap-4 rounded-xl border border-primary/25 p-4" onSubmit={submitProvision}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="m-0 text-base font-extrabold">{t("connection.wifiProvisionTitle")}</h3>
                <p className="m-0 mt-1 text-sm text-base-content/55">
                  {props.wifiProvisionAvailable
                    ? t("connection.wifiProvisionReady")
                    : t("connection.wifiProvisionRequiresBluetooth")}
                </p>
              </div>
              <button className="btn btn-primary btn-sm gap-2" type="button" disabled={refreshDisabled} onClick={props.onRefresh}>
                <AppIcon name="search" className="size-4" />
                {props.isRefreshing ? t("connection.scanning") : t("connection.scan")}
              </button>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">{t("connection.wifiNetwork")}</span>
                <select className="select select-bordered w-full" value={wifiSsid} disabled={!props.wifiProvisionAvailable || props.isWifiProvisioning} onChange={(event) => setWifiSsid(event.target.value)}>
                  <option value="">
                    {props.wifiNetworks.length === 0 ? t("connection.wifiScanPrompt") : t("connection.wifiSelectPrompt")}
                  </option>
                  {props.wifiNetworks.map((network) => (
                    <option key={`${network.ssid}-${network.channel}`} value={network.ssid}>{network.ssid} · {network.rssi} dBm</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-base-content/55">{t("connection.wifiPassword")}</span>
                <input className={inputBase} type="password" autoComplete="new-password" value={wifiPassword} disabled={!props.wifiProvisionAvailable || props.isWifiProvisioning} onChange={(event) => setWifiPassword(event.target.value)} />
              </label>
            </div>
            <button className="btn btn-primary justify-self-end" type="submit" disabled={!props.wifiProvisionAvailable || !wifiSsid || props.isWifiProvisioning}>
              {props.isWifiProvisioning && <span className="loading loading-spinner loading-sm" />}
              {props.isWifiProvisioning ? t("connection.wifiProvisioning") : t("connection.wifiProvisionConnect")}
            </button>
          </form>

          <form className="grid gap-4 rounded-xl border border-base-300 p-4 sm:grid-cols-[minmax(0,1fr)_8rem_auto] sm:items-end" onSubmit={submitWifi}>
            <label className="grid gap-1.5"><span className="text-xs font-bold text-base-content/55">{t("connection.existingDeviceIp")}</span><input className={inputBase} value={wifiHost} inputMode="decimal" autoComplete="off" onChange={(event) => setWifiHost(event.target.value)} /></label>
            <label className="grid gap-1.5"><span className="text-xs font-bold text-base-content/55">{t("connection.port")}</span><input className={inputBase} value={wifiPort} inputMode="numeric" autoComplete="off" onChange={(event) => setWifiPort(event.target.value)} /></label>
            <button className="btn" type="submit" disabled={props.isConnecting || props.isWifiProvisioning}>
              {props.isConnecting && <span className="loading loading-spinner loading-sm" />}
              {t("connection.directConnect")}
            </button>
          </form>
        </div>
      ) : (
        <div className="grid gap-3 p-5">
          <div className="flex justify-end">
            <button className="btn btn-primary btn-sm gap-2" type="button" disabled={refreshDisabled} onClick={props.onRefresh}><AppIcon name="search" className="size-4" />{props.isRefreshing ? t("connection.scanning") : t("connection.scan")}</button>
          </div>
          {props.devices.length === 0 ? (
            <div className="grid min-h-52 place-items-center rounded-xl border border-dashed border-base-300 text-base-content/35"><AppIcon name="bluetooth" className="size-10" /></div>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {props.devices.map((device) => {
                const signal = rssiSignal(device.rssi);
                return (
                  <button key={device.peripheralId} className="flex items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-3 text-left hover:border-primary/40 disabled:cursor-wait disabled:opacity-55" type="button" disabled={props.isConnecting} onClick={() => void selectBluetoothDevice(device)}>
                    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><AppIcon name="device" className="size-5" /></span>
                    <span className="min-w-0 flex-1"><span className="flex min-w-0 items-center gap-2"><strong className="block truncate text-sm">{device.alias ?? device.advertisedName}</strong>{device.trusted && <span className="badge badge-success badge-soft badge-xs shrink-0">{t("connection.trusted")}</span>}</span><span className="block truncate text-xs text-base-content/40">{device.advertisedName}</span></span>
                    <span className={`badge badge-soft badge-sm ${signalClass(signal)}`}>{device.rssi ?? "--"}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {pendingDevice && typeof document !== "undefined" && createPortal(
        <dialog className="modal modal-open" aria-labelledby="bluetooth-pairing-title">
          <form className="modal-box grid max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] max-w-none gap-4 overflow-y-auto p-5 sm:p-6" onSubmit={(event) => { event.preventDefault(); void connectBluetooth(); }}>
            <div>
              <h3 id="bluetooth-pairing-title" className="m-0 text-lg font-extrabold">{t("connection.bluetoothPairingTitle")}</h3>
              <p className="m-0 mt-1 truncate text-sm font-semibold text-base-content/60">{pendingDevice.advertisedName}</p>
              <p className="m-0 mt-1 text-sm text-base-content/55">{t("connection.bluetoothPairingDescription")}</p>
            </div>
            {props.connectionError && <div className="alert alert-error py-3 text-sm font-semibold" role="alert">{props.connectionError}</div>}
            {props.isConnecting && (
              <div className="alert alert-info gap-3 py-3 text-sm font-semibold" role="status" aria-live="polite">
                <span className="loading loading-spinner loading-sm shrink-0" />
                {t("connection.bluetoothProgress")}
              </div>
            )}
            <label className="grid gap-1.5"><span className="text-xs font-bold text-base-content/55">{t("connection.deviceName")}</span><input className={inputBase} value={aliasDraft} autoFocus disabled={props.isConnecting} onChange={(event) => setAliasDraft(event.target.value)} /></label>
            <label className="grid gap-1.5">
              <span className="text-xs font-bold text-base-content/55">{t("connection.bluetoothPairingPin")}</span>
              <input className={inputBase} value={pairingPinDraft} type="password" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" disabled={props.isConnecting} placeholder={t("connection.bluetoothPairingPlaceholder")} onChange={(event) => setPairingPinDraft(event.target.value.replace(/\D/g, "").slice(0, 6))} />
            </label>
            <div className="modal-action mt-0"><button className="btn btn-ghost" type="button" disabled={props.isConnecting} onClick={closePairingDialog}>{t("connection.cancel")}</button><button className="btn btn-primary" type="submit" disabled={props.isConnecting || !/^\d{6}$/.test(pairingPinDraft)}>{props.isConnecting && <span className="loading loading-spinner loading-sm" />}{t("connection.bluetoothPairConnect")}</button></div>
          </form>
          <button className="modal-backdrop cursor-default" type="button" disabled={props.isConnecting} aria-label={t("connection.close")} onClick={closePairingDialog} />
        </dialog>
      , document.body)}
    </section>
  );
}
