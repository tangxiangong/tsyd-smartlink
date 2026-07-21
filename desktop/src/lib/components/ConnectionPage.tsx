import { useState, type CSSProperties, type FormEvent } from "react";
import { useI18n } from "$lib/i18n-react";
import { buttonBase, eyebrow, focusRing, inputBase, pageShell, primaryButton } from "$lib/ui";
import type { BleDevice, BleWifiNetwork, ConnectionKind, SignalStrength } from "$lib/types";
import IconLabel from "./IconLabel";

type Props = {
  connectionKind: ConnectionKind;
  devices: BleDevice[];
  isRefreshing: boolean;
  connectionError: string;
  wifiNetworks: BleWifiNetwork[];
  wifiProvisionAvailable: boolean;
  isWifiProvisioning: boolean;
  onKindChange: (kind: ConnectionKind) => void;
  onConnectWifi: (host: string, port: number) => void | Promise<void>;
  onProvisionWifi: (ssid: string, password: string) => void | Promise<void>;
  onConnectBluetooth: (device: BleDevice, alias: string, pairingPin: string) => void | Promise<void>;
  onRefresh: () => void;
};

const signalTones = { strong: "ok", medium: "warn", weak: "danger", unknown: "info" } as const;

function rssiSignal(rssi?: number): SignalStrength | "unknown" {
  if (rssi === undefined) return "unknown";
  if (rssi >= -65) return "strong";
  if (rssi >= -80) return "medium";
  return "weak";
}

function badgeClass(tone: keyof typeof signalTones) {
  if (signalTones[tone] === "ok") return "badge-success";
  if (signalTones[tone] === "warn") return "badge-warning";
  if (signalTones[tone] === "danger") return "badge-error";
  return "badge-info";
}

function bluetoothSignal(device: BleDevice, t: ReturnType<typeof useI18n>["t"]) {
  const tone = rssiSignal(device.rssi);
  if (device.rssi === undefined) {
    return {
      tone,
      label: t("connection.signalUnknown"),
    };
  }

  return {
    tone,
    label: `RSSI ${device.rssi} dBm`,
  };
}

export default function ConnectionPage({
  connectionKind,
  devices,
  isRefreshing,
  connectionError,
  wifiNetworks,
  wifiProvisionAvailable,
  isWifiProvisioning,
  onKindChange,
  onConnectWifi,
  onProvisionWifi,
  onConnectBluetooth,
  onRefresh,
}: Props) {
  const { t } = useI18n();
  const [wifiHost, setWifiHost] = useState("192.168.4.1");
  const [wifiPort, setWifiPort] = useState("18080");
  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [aliasDraft, setAliasDraft] = useState("");
  const [pairingPinDraft, setPairingPinDraft] = useState("");
  const [pendingBluetoothDevice, setPendingBluetoothDevice] = useState<BleDevice | null>(null);
  const refreshLabel = t("connection.refresh");
  const emptyText = t("connection.empty");
  const refreshDisabled =
    isRefreshing || isWifiProvisioning || (connectionKind === "wifi" && !wifiProvisionAvailable);

  function openAliasDialog(device: BleDevice) {
    setPendingBluetoothDevice(device);
    setAliasDraft(device.alias ?? device.advertisedName);
    setPairingPinDraft("");
  }

  function closeAliasDialog() {
    setPendingBluetoothDevice(null);
    setAliasDraft("");
    setPairingPinDraft("");
  }

  function confirmAlias() {
    if (!pendingBluetoothDevice) return;
    const alias = aliasDraft.trim() || pendingBluetoothDevice.advertisedName;
    if (!/^\d{6}$/.test(pairingPinDraft)) return;
    onConnectBluetooth(pendingBluetoothDevice, alias, pairingPinDraft);
    setPendingBluetoothDevice(null);
  }

  function submitWifi(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const port = Number.parseInt(wifiPort, 10);
    onConnectWifi(wifiHost.trim(), Number.isFinite(port) ? port : 0);
  }

  function submitProvision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wifiSsid || isWifiProvisioning) return;
    onProvisionWifi(wifiSsid, wifiPassword);
  }

  return (
    <section className={pageShell} aria-labelledby="connection-title">
      <div>
        <p id="connection-title" className={eyebrow}>
          {t("connection.title")}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" className="tabs tabs-box w-full max-w-md p-1">
          <button
            role="tab"
            className={`tab flex-1 gap-2 font-semibold ${focusRing} ${connectionKind === "wifi" ? "tab-active" : ""}`}
            aria-selected={connectionKind === "wifi"}
            onClick={() => onKindChange("wifi")}
          >
            <IconLabel icon="wifi" label="WiFi" />
          </button>
          <button
            role="tab"
            className={`tab flex-1 gap-2 font-semibold ${focusRing} ${connectionKind === "bluetooth" ? "tab-active" : ""}`}
            aria-selected={connectionKind === "bluetooth"}
            onClick={() => onKindChange("bluetooth")}
          >
            <IconLabel icon="bluetooth" label={t("status.bluetooth")} />
          </button>
        </div>
        <button
          className={buttonBase}
          type="button"
          disabled={refreshDisabled}
          aria-busy={connectionKind === "bluetooth" && isRefreshing}
          aria-disabled={refreshDisabled}
          onClick={onRefresh}
        >
          <IconLabel icon={connectionKind === "wifi" ? "refresh" : "search"} label={refreshLabel} />
        </button>
      </div>

      {connectionError && (
        <div className="alert alert-error shadow-sm" role="alert">
          <span className="truncate text-sm font-semibold">{connectionError}</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
        {connectionKind === "wifi" ? (
          <div className="col-span-full grid gap-3">
            <form className="card border border-primary/25 bg-base-100 shadow-sm" onSubmit={submitProvision}>
              <div className="card-body grid gap-4 p-4">
                <div>
                  <h2 className="m-0 text-base font-bold">{t("connection.wifiProvisionTitle")}</h2>
                  <p className="m-0 mt-1 text-sm text-base-content/60">
                    {wifiProvisionAvailable
                      ? t("connection.wifiProvisionReady")
                      : t("connection.wifiProvisionRequiresBluetooth")}
                  </p>
                </div>
                <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                  <label className="grid gap-1.5">
                    <span className="text-xs font-semibold text-base-content/60">
                      {t("connection.wifiNetwork")}
                    </span>
                    <select
                      className="select select-bordered w-full"
                      value={wifiSsid}
                      disabled={!wifiProvisionAvailable || isWifiProvisioning}
                      onChange={(event) => setWifiSsid(event.target.value)}
                    >
                      <option value="">
                        {wifiNetworks.length === 0
                          ? t("connection.wifiScanPrompt")
                          : t("connection.wifiSelectPrompt")}
                      </option>
                      {wifiNetworks.map((network) => (
                        <option key={`${network.ssid}-${network.channel}`} value={network.ssid}>
                          {network.ssid} · {network.rssi} dBm
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1.5">
                    <span className="text-xs font-semibold text-base-content/60">
                      {t("connection.wifiPassword")}
                    </span>
                    <input
                      className={inputBase}
                      type="password"
                      value={wifiPassword}
                      autoComplete="new-password"
                      disabled={!wifiProvisionAvailable || isWifiProvisioning}
                      onChange={(event) => setWifiPassword(event.target.value)}
                    />
                  </label>
                  <button
                    className={`${buttonBase} ${primaryButton}`}
                    type="submit"
                    disabled={!wifiProvisionAvailable || !wifiSsid || isWifiProvisioning}
                  >
                    {isWifiProvisioning && <span className="loading loading-spinner loading-sm" />}
                    <IconLabel
                      icon="wifi"
                      label={
                        isWifiProvisioning
                          ? t("connection.wifiProvisioning")
                          : t("connection.wifiProvisionConnect")
                      }
                    />
                  </button>
                </div>
              </div>
            </form>

            <form className="card border border-base-300 bg-base-100 shadow-sm" onSubmit={submitWifi}>
              <div className="card-body grid gap-4 p-4 sm:grid-cols-[minmax(0,1fr)_9rem_auto] sm:items-end">
                <label className="grid gap-1.5">
                  <span className="text-xs font-semibold text-base-content/60">
                    {t("connection.existingDeviceIp")}
                  </span>
                  <input
                    className={inputBase}
                    value={wifiHost}
                    inputMode="decimal"
                    autoComplete="off"
                    onChange={(event) => setWifiHost(event.target.value)}
                  />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-xs font-semibold text-base-content/60">
                    {t("connection.port")}
                  </span>
                  <input
                    className={inputBase}
                    value={wifiPort}
                    inputMode="numeric"
                    autoComplete="off"
                    onChange={(event) => setWifiPort(event.target.value)}
                  />
                </label>
                <button className={buttonBase} type="submit">
                  <IconLabel icon="link" label={t("connection.directConnect")} />
                </button>
              </div>
            </form>
          </div>
        ) : devices.length === 0 ? (
          <div className="col-span-full grid min-h-40 place-items-center gap-2 rounded-box border border-dashed border-base-300 bg-base-100 text-base-content/55">
            <IconLabel icon="search" label={emptyText} size={22} />
          </div>
        ) : (
          devices.map((device) => {
            const signal = bluetoothSignal(device, t);
            return (
              <article
                key={device.peripheralId}
                className="card border border-base-300 bg-base-100 shadow-sm transition-shadow hover:shadow-md"
              >
                <div className="card-body grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-3 p-4">
                  <div className="grid size-12 place-items-center self-start rounded-box bg-primary/12 text-primary">
                    <span
                      aria-hidden="true"
                      className="inline-block size-6 bg-current [mask-image:var(--device-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--device-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
                      style={{ "--device-icon-url": "url('/icons/bluetooth.svg')" } as CSSProperties}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="card-title m-0 truncate text-base">{device.alias ?? device.advertisedName}</h2>
                      {device.lastConnected && (
                        <span className="badge badge-soft badge-success badge-sm shrink-0 font-semibold">
                          {t("connection.recent")}
                        </span>
                      )}
                      {device.trusted && (
                        <span className="badge badge-soft badge-info badge-sm shrink-0 font-semibold">
                          {t("connection.trusted")}
                        </span>
                      )}
                    </div>
                    <p className="m-0 mt-0.5 truncate text-sm font-medium text-base-content/60">
                      {device.alias ? device.advertisedName : device.peripheralId}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className={`badge badge-soft badge-sm ${badgeClass(signal.tone)}`}>{signal.label}</span>
                      <span className="truncate text-xs font-medium text-base-content/55">{device.peripheralId}</span>
                    </div>
                  </div>
                  <div className="col-span-2 flex justify-end">
                    <button className={`${buttonBase} ${primaryButton}`} type="button" onClick={() => openAliasDialog(device)}>
                      <IconLabel icon="link" label={t("connection.connect")} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {pendingBluetoothDevice && (
        <dialog className="modal modal-open">
          <div className="modal-box max-w-md">
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                confirmAlias();
              }}
            >
              <div className="grid gap-1.5">
                <h2 className="m-0 text-base font-bold">{t("connection.bluetoothPairingTitle")}</h2>
                <p className="m-0 truncate text-sm font-medium text-base-content/60">
                  {pendingBluetoothDevice.advertisedName}
                </p>
                <p className="m-0 text-sm text-base-content/60">
                  {t("connection.bluetoothPairingDescription")}
                </p>
              </div>

              <label className="grid gap-1.5">
                <span className="text-xs font-semibold text-base-content/60">{t("connection.deviceName")}</span>
                <input
                  className={inputBase}
                  value={aliasDraft}
                  autoFocus
                  onChange={(event) => setAliasDraft(event.target.value)}
                />
              </label>

              <label className="grid gap-1.5">
                <span className="text-xs font-semibold text-base-content/60">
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
                  placeholder={t("connection.bluetoothPairingPlaceholder")}
                  aria-label={t("connection.bluetoothPairingPin")}
                  onChange={(event) => setPairingPinDraft(event.target.value.replace(/\D/g, "").slice(0, 6))}
                />
              </label>

              <div className="modal-action mt-0">
                <button className="btn btn-ghost font-semibold" type="button" onClick={closeAliasDialog}>
                  {t("connection.cancel")}
                </button>
                <button
                  className={`${buttonBase} ${primaryButton}`}
                  type="submit"
                  disabled={!/^\d{6}$/.test(pairingPinDraft)}
                >
                  <IconLabel icon="link" label={t("connection.bluetoothPairConnect")} />
                </button>
              </div>
            </form>
          </div>
          <form method="dialog" className="modal-backdrop">
            <button type="button" onClick={closeAliasDialog}>
              {t("connection.close")}
            </button>
          </form>
        </dialog>
      )}
    </section>
  );
}
