import type { CSSProperties } from "react";
import { buttonBase, eyebrow, focusRing, pageShell, primaryButton } from "$lib/ui";
import { signalText } from "$lib/format";
import IconLabel from "./IconLabel";
import type { ConnectionKind, WirelessDevice } from "$lib/types";

type Props = {
  connectionKind: ConnectionKind;
  devices: WirelessDevice[];
  onKindChange: (kind: ConnectionKind) => void;
  onConnectDevice: (device: WirelessDevice) => void;
  onRefresh: () => void;
};

const signalTones = { strong: "ok", medium: "warn", weak: "danger" } as const;

export default function ConnectionPage({ connectionKind, devices, onKindChange, onConnectDevice, onRefresh }: Props) {
  const refreshLabel = "刷新";
  const emptyText = "未发现";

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
        <button className={`${buttonBase}`} type="button" onClick={onRefresh}>
          <IconLabel icon={connectionKind === "wifi" ? "refresh" : "search"} label={refreshLabel} />
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
        {devices.length === 0 ? (
          <div className="col-span-full grid min-h-40 place-items-center gap-2 rounded-box border border-dashed border-base-300 bg-base-100 text-base-content/55">
            <IconLabel icon="search" label={emptyText} size={22} />
          </div>
        ) : (
          devices.map((device) => (
            <article
              key={device.id}
              className="card border border-base-300 bg-base-100 shadow-sm transition-shadow hover:shadow-md"
            >
              <div className="card-body grid grid-cols-[auto_minmax(0,1fr)] gap-x-3.5 gap-y-3 p-4">
                <div className="grid size-12 place-items-center self-start rounded-box bg-primary/12 text-primary">
                  <span
                    aria-hidden="true"
                    className="inline-block size-6 bg-current [mask-image:var(--device-icon-url)] [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] [-webkit-mask-image:var(--device-icon-url)] [-webkit-mask-position:center] [-webkit-mask-repeat:no-repeat] [-webkit-mask-size:contain]"
                    style={{ "--device-icon-url": `url('/icons/${device.kind}.svg')` } as CSSProperties}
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
                    <span
                      className={`badge badge-soft badge-sm ${signalTones[device.signal] === "ok" ? "badge-success" : signalTones[device.signal] === "warn" ? "badge-warning" : "badge-error"}`}
                    >
                      {signalText(device.signal)}
                    </span>
                    <span className="text-xs font-medium text-base-content/55">{device.hint}</span>
                  </div>
                </div>
                <div className="col-span-2 flex justify-end">
                  <button className={`${buttonBase} ${primaryButton}`} type="button" onClick={() => onConnectDevice(device)}>
                    <IconLabel icon="link" label="连接" />
                  </button>
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
