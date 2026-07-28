import { useState } from "react";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import { deviceRegistry, type DeviceSession } from "$lib/device-kernel";
import { useI18n } from "$lib/i18n-react";
import type { BleDevice, ConnectionKind, CurrentWifiNetwork } from "$lib/types";
import { statusBadge } from "$lib/ui";
import AppIcon from "./AppIcon";
import ConnectionPage from "./ConnectionPage";

type Props = {
  sessions: DeviceSession[];
  connectionKind: ConnectionKind;
  devices: BleDevice[];
  currentWifiNetwork: CurrentWifiNetwork | null;
  isWifiNetworkLoading: boolean;
  isWifiProvisioning: boolean;
  isRefreshing: boolean;
  isConnecting: boolean;
  connectionError: string;
  onConnectionFlowReset: () => void;
  onKindChange: (kind: ConnectionKind) => void;
  onConnectWifiDevice: (device: BleDevice, alias: string, pairingPin?: string) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onConnectBluetooth: (device: BleDevice, alias: string, pairingPin?: string) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onRefresh: () => void;
  onOpenSession: (sessionId: string) => void;
  onDisconnect: (sessionId: string) => void;
  onForgetTrustedDevice: (trustedDeviceId: string) => Promise<void>;
};

type ForgetCandidate = {
  trustedDeviceId: string;
  alias: string;
  reopenDevices: boolean;
};

const stateTones = { idle: "muted", running: "ok", paused: "warn", fault: "danger", unknown: "info" } as const;

export default function OverviewPage(props: Props) {
  const { locale, t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [forgetCandidate, setForgetCandidate] = useState<ForgetCandidate | null>(null);
  const [isForgetting, setIsForgetting] = useState(false);
  const [forgetError, setForgetError] = useState("");
  const online = props.sessions.filter((session) => session.connectionState === "connected");
  const running = online.filter((session) => session.summary.runState === "running").length;
  const alarms = online.reduce((count, session) => count + session.summary.alarmCount, 0);

  function openConnectionPage() {
    props.onConnectionFlowReset();
    setAdding(true);
  }

  function closeConnectionPage() {
    props.onConnectionFlowReset();
    setAdding(false);
  }

  return (
    <section className="grid gap-4">
      <header className="flex min-h-12 items-center justify-between gap-4">
        <h1 className="m-0 text-2xl font-extrabold tracking-[-0.03em]">{t("nav.connectShort")}</h1>
        <button className="btn btn-primary gap-2 font-bold" type="button" onClick={openConnectionPage}>
          <AppIcon name="plus" className="size-4" />
          {t("overview.addDevice")}
        </button>
      </header>

      <div className="grid grid-cols-3 overflow-hidden rounded-2xl border border-base-300 bg-base-100 shadow-sm" aria-label={t("overview.stats")}>
        {[
          [t("overview.online"), online.length, "text-primary"],
          [t("overview.running"), running, "text-success"],
          [t("overview.alarms"), alarms, alarms > 0 ? "text-error" : "text-base-content"],
        ].map(([label, value, tone], index) => (
          <article key={String(label)} className={`flex items-center gap-3 px-4 py-3.5 sm:px-5 ${index > 0 ? "border-l border-base-300" : ""}`}>
            <strong className={`text-2xl font-black tabular-nums ${tone}`}>{value}</strong>
            <span className="text-xs font-bold text-base-content/45 sm:text-sm">{label}</span>
          </article>
        ))}
      </div>

      {props.sessions.length === 0 ? (
        <button className="group grid min-h-72 place-items-center rounded-2xl border border-dashed border-base-300 bg-base-100 text-base-content/45 transition-colors hover:border-primary/40 hover:text-primary" type="button" onClick={openConnectionPage}>
          <span className="grid justify-items-center gap-3">
            <span className="grid size-16 place-items-center rounded-2xl bg-base-200 group-hover:bg-primary/10">
              <AppIcon name="devices" className="size-8" />
            </span>
            <strong className="text-sm">{t("overview.emptyTitle")}</strong>
          </span>
        </button>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {props.sessions.map((session) => {
            const module = deviceRegistry.byId(session.moduleId);
            const modelName = module?.displayName(session.profile, locale) ?? t("device.unknownModel");
            const trustedDeviceId = session.profile.trustedDeviceId;
            return (
              <article key={session.profile.sessionId} className="rounded-2xl border border-base-300 bg-base-100 p-4 shadow-sm transition-[transform,border-color,box-shadow] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md">
                <div className="flex items-start gap-3">
                  <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <AppIcon name="device" className="size-6" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="m-0 truncate text-base font-extrabold">{session.profile.alias}</h2>
                      <span className={statusBadge(stateTones[session.summary.runState])}>{t(`device.state.${session.summary.runState}` as never)}</span>
                    </div>
                    <p className="m-0 mt-1 truncate text-xs font-semibold text-base-content/45">{modelName}</p>
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-base-200 pt-3">
                  <span className="truncate text-xs font-semibold text-base-content/40">{session.profile.transport === "wifi" ? "WiFi" : t("status.bluetooth")}</span>
                  <div className="flex items-center gap-1">
                    <button className="btn btn-ghost btn-sm btn-square" type="button" aria-label={t("device.disconnect")} onClick={() => props.onDisconnect(session.profile.sessionId)}><AppIcon name="unplug" className="size-4" /></button>
                    {trustedDeviceId && (
                      <button
                        className="btn btn-ghost btn-sm btn-square text-error hover:bg-error/10"
                        type="button"
                        aria-label={t("device.forget")}
                        onClick={() => {
                          setForgetError("");
                          setForgetCandidate({
                            trustedDeviceId,
                            alias: session.profile.alias,
                            reopenDevices: false,
                          });
                        }}
                      >
                        <AppIcon name="trash" className="size-4" />
                      </button>
                    )}
                    <button className="btn btn-primary btn-sm btn-square" type="button" aria-label={t("device.open")} onClick={() => props.onOpenSession(session.profile.sessionId)}><AppIcon name="arrow" className="size-4" /></button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {adding && (
        <dialog className="modal modal-open">
          <div className="modal-box max-h-[88dvh] max-w-3xl overflow-y-auto p-0">
            <ConnectionPage
              connectionKind={props.connectionKind}
              devices={props.devices}
              currentWifiNetwork={props.currentWifiNetwork}
              isWifiNetworkLoading={props.isWifiNetworkLoading}
              isWifiProvisioning={props.isWifiProvisioning}
              isRefreshing={props.isRefreshing}
              isConnecting={props.isConnecting}
              connectionError={props.connectionError}
              onKindChange={props.onKindChange}
              onConnectWifiDevice={props.onConnectWifiDevice}
              onConnectBluetooth={props.onConnectBluetooth}
              onRequestForget={(device) => {
                closeConnectionPage();
                setForgetError("");
                setForgetCandidate({
                  trustedDeviceId: device.peripheralId,
                  alias: device.alias ?? device.advertisedName,
                  reopenDevices: true,
                });
              }}
              onRefresh={props.onRefresh}
              onClose={() => {
                if (!props.isConnecting && !props.isWifiProvisioning) {
                  closeConnectionPage();
                }
              }}
            />
          </div>
          <button className="modal-backdrop cursor-default" type="button" disabled={props.isConnecting || props.isWifiProvisioning} aria-label={t("connection.close")} onClick={closeConnectionPage} />
        </dialog>
      )}

      {forgetCandidate && (
        <dialog className="modal modal-open" aria-labelledby="forget-device-title">
          <div className="modal-box max-w-md">
            <span className="grid size-12 place-items-center rounded-2xl bg-error/10 text-error">
              <AppIcon name="trash" className="size-6" />
            </span>
            <h2 id="forget-device-title" className="m-0 mt-4 text-xl font-extrabold">
              {t("device.forgetTitle")}
            </h2>
            <p className="m-0 mt-2 text-sm font-bold text-base-content/70">
              {forgetCandidate.alias}
            </p>
            <p className="m-0 mt-2 text-sm leading-6 text-base-content/55">
              {t("device.forgetDescription")}
            </p>
            {forgetError && (
              <div className="alert alert-error mt-4 py-3 text-sm font-semibold" role="alert">
                {forgetError}
              </div>
            )}
            <div className="modal-action">
              <button
                className="btn btn-ghost"
                type="button"
                disabled={isForgetting}
                onClick={() => {
                  setForgetCandidate(null);
                  if (forgetCandidate.reopenDevices) openConnectionPage();
                }}
              >
                {t("connection.cancel")}
              </button>
              <button
                className="btn btn-error"
                type="button"
                disabled={isForgetting}
                onClick={() => {
                  setIsForgetting(true);
                  setForgetError("");
                  void props.onForgetTrustedDevice(forgetCandidate.trustedDeviceId)
                    .then(() => {
                      setForgetCandidate(null);
                      if (forgetCandidate.reopenDevices) openConnectionPage();
                    })
                    .catch((error) => {
                      const message = error instanceof Error ? error.message : String(error);
                      setForgetError(t("device.forgetFailed", { message }));
                    })
                    .finally(() => setIsForgetting(false));
                }}
              >
                {isForgetting && <span className="loading loading-spinner loading-sm" />}
                {isForgetting ? t("device.forgetting") : t("device.forgetConfirm")}
              </button>
            </div>
          </div>
          <button
            className="modal-backdrop cursor-default"
            type="button"
            disabled={isForgetting}
            aria-label={t("connection.close")}
            onClick={() => {
              setForgetCandidate(null);
              if (forgetCandidate.reopenDevices) openConnectionPage();
            }}
          />
        </dialog>
      )}
    </section>
  );
}
