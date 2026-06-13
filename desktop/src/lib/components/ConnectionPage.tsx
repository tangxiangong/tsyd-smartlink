import { useState, type CSSProperties } from "react";
import { signalText } from "$lib/format";
import { wifiDevices } from "$lib/mock-data";
import { buttonBase, eyebrow, focusRing, inputBase, pageShell, primaryButton } from "$lib/ui";
import type { BleDevice, ConnectionKind, SignalStrength, WirelessDevice } from "$lib/types";
import IconLabel from "./IconLabel";

type Props = {
  connectionKind: ConnectionKind;
  devices: BleDevice[];
  isRefreshing: boolean;
  connectionError: string;
  onKindChange: (kind: ConnectionKind) => void;
  onConnectBluetooth: (device: BleDevice, alias: string) => void | Promise<void>;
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

function wifiSignal(device: WirelessDevice) {
  return {
    tone: device.signal,
    label: signalText(device.signal),
  };
}

function bluetoothSignal(device: BleDevice) {
  const tone = rssiSignal(device.rssi);
  if (device.rssi === undefined) {
    return {
      tone,
      label: "信号未知",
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
  onKindChange,
  onConnectBluetooth,
  onRefresh,
}: Props) {
  const [aliasDraft, setAliasDraft] = useState("");
  const [pendingBluetoothDevice, setPendingBluetoothDevice] = useState<BleDevice | null>(null);
  const refreshLabel = "刷新";
  const emptyText = "未发现";
  const wifiActionsDisabled = connectionKind === "wifi";

  function openAliasDialog(device: BleDevice) {
    setPendingBluetoothDevice(device);
    setAliasDraft(device.alias ?? device.advertisedName);
  }

  function closeAliasDialog() {
    setPendingBluetoothDevice(null);
    setAliasDraft("");
  }

  function confirmAlias() {
    if (!pendingBluetoothDevice) return;
    const alias = aliasDraft.trim() || pendingBluetoothDevice.advertisedName;
    onConnectBluetooth(pendingBluetoothDevice, alias);
    setPendingBluetoothDevice(null);
  }

  return (
    <section className={pageShell} aria-labelledby="connection-title">
      <div>
        <p id="connection-title" className={eyebrow}>
          连接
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
            <IconLabel icon="bluetooth" label="蓝牙" />
          </button>
        </div>
        <button
          className={buttonBase}
          type="button"
          disabled={wifiActionsDisabled || isRefreshing}
          aria-busy={connectionKind === "bluetooth" && isRefreshing}
          aria-disabled={wifiActionsDisabled || isRefreshing}
          onClick={onRefresh}
        >
          <IconLabel icon={connectionKind === "wifi" ? "refresh" : "search"} label={refreshLabel} />
        </button>
      </div>

      {connectionKind === "bluetooth" && connectionError && (
        <div className="alert alert-error shadow-sm" role="alert">
          <span className="truncate text-sm font-semibold">{connectionError}</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
        {connectionKind === "wifi" ? (
          wifiDevices.map((device) => {
            const signal = wifiSignal(device);
            return (
              <article
                key={device.id}
                className="card border border-base-300 bg-base-100 shadow-sm transition-shadow hover:shadow-md"
              >
                <div className="card-body grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-3 p-4">
                  <div className="grid size-12 place-items-center self-start rounded-box bg-primary/12 text-primary">
                    <span
                      aria-hidden="true"
                      className="inline-block size-6 bg-current [mask-image:var(--device-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--device-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
                      style={{ "--device-icon-url": "url('/icons/wifi.svg')" } as CSSProperties}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <h2 className="card-title m-0 truncate text-base">{device.name}</h2>
                      {device.lastConnected && (
                        <span className="badge badge-soft badge-success badge-sm shrink-0 font-semibold">最近连接</span>
                      )}
                    </div>
                    <p className="m-0 mt-0.5 truncate text-sm font-medium text-base-content/60">{device.serial}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className={`badge badge-soft badge-sm ${badgeClass(signal.tone)}`}>{signal.label}</span>
                      <span className="text-xs font-medium text-base-content/55">{device.hint}</span>
                    </div>
                  </div>
                  <div className="col-span-2 flex justify-end">
                    <button
                      className={`${buttonBase} ${primaryButton} cursor-not-allowed opacity-60`}
                      type="button"
                      disabled
                      aria-disabled="true"
                    >
                      <IconLabel icon="link" label="连接" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })
        ) : devices.length === 0 ? (
          <div className="col-span-full grid min-h-40 place-items-center gap-2 rounded-box border border-dashed border-base-300 bg-base-100 text-base-content/55">
            <IconLabel icon="search" label={emptyText} size={22} />
          </div>
        ) : (
          devices.map((device) => {
            const signal = bluetoothSignal(device);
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
                        <span className="badge badge-soft badge-success badge-sm shrink-0 font-semibold">最近连接</span>
                      )}
                      {device.trusted && (
                        <span className="badge badge-soft badge-info badge-sm shrink-0 font-semibold">已信任</span>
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
                      <IconLabel icon="link" label="连接" />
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
                <h2 className="m-0 text-base font-bold">蓝牙连接</h2>
                <p className="m-0 truncate text-sm font-medium text-base-content/60">
                  {pendingBluetoothDevice.advertisedName}
                </p>
              </div>

              <label className="grid gap-1.5">
                <span className="text-xs font-semibold text-base-content/60">设备名称</span>
                <input
                  className={inputBase}
                  value={aliasDraft}
                  autoFocus
                  onChange={(event) => setAliasDraft(event.target.value)}
                />
              </label>

              <div className="modal-action mt-0">
                <button className="btn btn-ghost font-semibold" type="button" onClick={closeAliasDialog}>
                  取消
                </button>
                <button className={`${buttonBase} ${primaryButton}`} type="submit">
                  <IconLabel icon="link" label="连接" />
                </button>
              </div>
            </form>
          </div>
          <form method="dialog" className="modal-backdrop">
            <button type="button" onClick={closeAliasDialog}>
              关闭
            </button>
          </form>
        </dialog>
      )}
    </section>
  );
}
