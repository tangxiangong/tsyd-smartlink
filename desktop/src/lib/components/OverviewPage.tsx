import DesktopDialog from "./DesktopDialog";
import type { SerialConnectInput } from "$lib/serial-client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BleConnectAttemptResult } from "$lib/ble-client";
import type { DeviceSession } from "$lib/device-kernel";
import { identifyDevice } from "$lib/device-identification";
import { useI18n } from "$lib/i18n-react";
import {
  fallbackConnectionKind,
  probeHostLinkCapabilities,
  type HostLinkCapabilities,
} from "$lib/host-capabilities";
import {
  buildTrustedDeviceAvailability,
  trustedBluetoothBlockReason,
  type TrustedDevicePresence,
} from "$lib/trusted-device-status";
import type { BleDevice, ConnectionKind, CurrentWifiNetwork, LanWifiDevice, TrustedBleDevice, TrustedWifiConnectResult, TrustedWifiDevice } from "$lib/types";
import { statusBadge } from "$lib/ui";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
import type {
  WifiOnboardingEndpoint,
  WifiOnboardingStartResult,
} from "$lib/wifi-onboarding-client";
import AppIcon from "./AppIcon";
import ConnectionPage from "./ConnectionPage";
import DeviceTypeIcon from "./DeviceTypeIcon";
import SignalIndicator from "./SignalIndicator";
import RealtimeAlarmCenter, { type RealtimeAlarmSource } from "./RealtimeAlarmCenter";

type Props = {
  onConnectSerial: (input: SerialConnectInput) => Promise<boolean>;
  alarmSources: readonly RealtimeAlarmSource[];
  sessions: DeviceSession[];
  trustedDevices: TrustedBleDevice[];
  trustedWifiDevices: TrustedWifiDevice[];
  /** Trusted WiFi devices that answered the last presence probe. */
  reachableWifiDeviceIds: string[];
  /** Set when the presence probe itself failed, as opposed to finding nothing. */
  wifiPresenceError: string;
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
    device: TrustedWifiDevice,
  ) => TrustedWifiConnectResult | Promise<TrustedWifiConnectResult>;
  onConnectBluetooth: (device: BleDevice, alias: string, pairingPin: string | undefined, rememberTrust: boolean) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;
  onRefresh: () => void;
  onOpenSession: (sessionId: string) => void;
  onDisconnect: (sessionId: string) => void;
  disconnectingSessionId: string | null;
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
  const addDeviceTrigger = useRef<HTMLButtonElement>(null);
  const forgetTrigger = useRef<HTMLButtonElement>(null);
  const [forgetCandidate, setForgetCandidate] = useState<ForgetCandidate | null>(null);
  const [isForgetting, setIsForgetting] = useState(false);
  const [forgetError, setForgetError] = useState("");
  const [quickConnectingId, setQuickConnectingId] = useState<string | null>(null);
  const [initialPairingDevice, setInitialPairingDevice] = useState<BleDevice | null>(null);
  const [wifiOnboardingBusy, setWifiOnboardingBusy] = useState(false);
  const [hostCapabilities, setHostCapabilities] =
    useState<HostLinkCapabilities | null>(null);

  // Re-probed whenever the connection dialog opens or closes, so a Bluetooth
  // dongle plugged in mid-session is picked up without restarting the app. The
  // fallback only moves the selection while the dialog is open: outside it the
  // kind is the user's standing choice, not a tab they are looking at.
  useEffect(() => {
    let cancelled = false;
    void probeHostLinkCapabilities().then((capabilities) => {
      if (cancelled) return;
      setHostCapabilities(capabilities);
      if (!adding) return;
      const fallback = fallbackConnectionKind(
        props.connectionKind,
        capabilities,
      );
      if (fallback !== null) props.onKindChange(fallback);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);
  const online = props.sessions.filter((session) => session.connectionState === "connected");
  const trustedDeviceAvailability = useMemo(() => {
    const connectedSessions = new Map<string, string>();
    for (const session of online) {
      if (session.profile.trustedDeviceId) {
        connectedSessions.set(
          session.profile.trustedDeviceId,
          session.profile.sessionId,
        );
      }
    }
    return buildTrustedDeviceAvailability(
      props.trustedDevices,
      props.devices,
      connectedSessions,
    );
  }, [online, props.devices, props.trustedDevices]);
  const running = online.filter((session) => session.summary.runState === "running").length;
  const alarms = online.filter((session) => session.summary.alarmCount > 0).length;

  function openConnectionPage() {
    props.onConnectionFlowReset();
    setInitialPairingDevice(null);
    setAdding(true);
  }

  function closeConnectionPage() {
    props.onConnectionFlowReset();
    setInitialPairingDevice(null);
    setAdding(false);
  }

  function formatLastConnected(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  }

  async function quickConnect(device: BleDevice, alias: string) {
    setQuickConnectingId(device.peripheralId);
    try {
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => resolve()),
      );
      const result = await props.onConnectBluetooth(device, alias, undefined, true);
      if (result === "pairing-required") {
        props.onKindChange("bluetooth");
        setInitialPairingDevice(device);
        setAdding(true);
      }
    } finally {
      setQuickConnectingId(null);
    }
  }

  async function quickConnectWifi(device: TrustedWifiDevice) {
    setQuickConnectingId(`wifi:${device.deviceId}`);
    try {
      await new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => resolve()),
      );
      await props.onConnectTrustedWifi(device);
    } finally {
      setQuickConnectingId(null);
    }
  }

  return (
    <section className="liquid-overview grid gap-4">
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-4">
        <h1 className="m-0 text-2xl font-extrabold tracking-[-0.03em]">{t("nav.connectShort")}</h1>
        <div className="relative flex flex-wrap items-center justify-end gap-2">
          <button ref={addDeviceTrigger} className="btn btn-primary gap-2 font-bold" type="button" onClick={openConnectionPage}>
            <AppIcon name="plus" className="size-4" />
            {t("overview.add")}
          </button>
          <RealtimeAlarmCenter sources={props.alarmSources} showDeviceName notificationPlacement="before-actions" />
        </div>
      </header>

      <div className="liquid-stats grid grid-cols-3 overflow-hidden rounded-2xl" aria-label={t("overview.stats")}>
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

      <section className="liquid-panel overflow-hidden rounded-2xl">
        <header className="flex items-center justify-between gap-4 border-b border-base-300 px-4 py-3.5 sm:px-5">
          <h2 className="m-0 text-base font-extrabold">
            {t("overview.trustedDevices")}
          </h2>
          <button
            className={`btn btn-primary btn-sm gap-2${
              props.isRefreshing ? " liquid-scan-pending" : ""
            }`}
            type="button"
            aria-busy={props.isRefreshing}
            disabled={props.isRefreshing || props.isConnecting}
            onClick={props.onRefresh}
          >
            {props.isRefreshing ? (
              <span className="loading loading-spinner loading-xs" />
            ) : (
              <AppIcon name="refresh" className="size-4" />
            )}
            {t("overview.refreshPresence")}
          </button>
        </header>

        {trustedDeviceAvailability.length === 0 && props.trustedWifiDevices.length === 0 ? (
          <div className="grid min-h-36 place-items-center px-4 py-8 text-center text-base-content/40">
            <span className="grid justify-items-center gap-3">
              <AppIcon name="devices" className="size-8" />
              <strong className="text-sm">{t("overview.noTrustedDevices")}</strong>
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-1 justify-start gap-3 p-3 sm:grid-cols-[repeat(auto-fill,minmax(17rem,20rem))] sm:p-4">
            {trustedDeviceAvailability.map((item) => {
              const { trustedDevice, scannedDevice, sessionId, presence } = item;
              const presentation = identifyDevice(
                trustedDevice.advertisedName,
                locale,
              );
              const isQuickConnecting =
                quickConnectingId === trustedDevice.peripheralId;
              const blockReason = trustedBluetoothBlockReason(
                presence,
                hostCapabilities,
              );
              // A scan list outlives the radio it came from, so a device can
              // still read as online right after the adapter went away. Present
              // it as out of reach, or the card contradicts its own badge.
              const displayPresence: TrustedDevicePresence =
                blockReason === "adapterUnavailable" ? "offline" : presence;
              const presenceTone =
                isQuickConnecting
                  ? "badge-primary"
                  : displayPresence === "connected"
                  ? "badge-success"
                  : displayPresence === "online"
                    ? "badge-info"
                    : "badge-ghost";
              return (
                <article
                  key={trustedDevice.peripheralId}
                  className={`liquid-device-card group relative overflow-hidden rounded-xl border p-4 transition-[border-color,box-shadow,transform] ${
                    displayPresence === "offline"
                      ? "border-base-300 bg-base-200/35"
                      : "border-primary/25 bg-base-100 hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md"
                  }`}
                >
                  <span
                    className={`absolute inset-y-0 left-0 w-1 ${
                      displayPresence === "connected"
                        ? "bg-success"
                        : displayPresence === "online"
                          ? "bg-info"
                          : "bg-base-300"
                    }`}
                  />
                  <div className="flex items-start gap-3">
                    <span
                      className={`grid size-11 shrink-0 place-items-center rounded-xl ${
                        displayPresence === "offline"
                          ? "bg-base-300/60 text-base-content/35"
                          : "bg-primary/10 text-primary"
                      }`}
                    >
                      <DeviceTypeIcon type={presentation.type} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <h3 className="m-0 truncate text-sm font-extrabold">
                          {trustedDevice.alias || presentation.displayName}
                        </h3>
                        <span className={`badge badge-soft badge-sm shrink-0 ${presenceTone}`}>
                          {isQuickConnecting
                            ? t("overview.connecting")
                            : blockReason === "adapterUnavailable"
                            ? t("overview.presence.adapterUnavailable")
                            : t(`overview.presence.${displayPresence}` as never)}
                        </span>
                      </div>
                      <p className="m-0 mt-1 truncate text-xs font-semibold text-base-content/45">
                        {trustedDevice.advertisedName}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-base-300/70 pt-3">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-base-content/40">
                      <AppIcon name="bluetooth" className="size-3.5 shrink-0" />
                      <span className="min-w-0">
                        {t("overview.lastConnected", {
                          time: formatLastConnected(trustedDevice.lastConnectedAt),
                        })}
                      </span>
                      {scannedDevice?.rssi !== undefined && (
                        <SignalIndicator rssi={scannedDevice.rssi} className="size-4" />
                      )}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        className="btn btn-ghost btn-sm btn-square text-error hover:bg-error/10"
                        type="button"
                        disabled={props.isConnecting}
                        aria-label={t("device.forget")}
                        title={t("device.forget")}
                        onClick={(event) => {
                          forgetTrigger.current = event.currentTarget;
                          setForgetError("");
                          setForgetCandidate({
                            trustedDeviceId: trustedDevice.peripheralId,
                            alias: trustedDevice.alias,
                            reopenDevices: false,
                          });
                        }}
                      >
                        <AppIcon name="trash" className="size-5" />
                      </button>
                      {presence === "connected" && sessionId ? (
                        <button
                          className="btn btn-primary btn-sm gap-1.5"
                          type="button"
                          onClick={() => props.onOpenSession(sessionId)}
                        >
                          {t("device.open")}
                          <AppIcon name="arrow" className="size-3.5" />
                        </button>
                      ) : (
                        <button
                          className={`btn btn-sm gap-1.5 ${
                            isQuickConnecting
                              ? "liquid-quick-connect-pending btn-primary"
                              : presence === "online"
                                ? "btn-primary"
                                : "btn-ghost"
                          }`}
                          type="button"
                          aria-busy={isQuickConnecting}
                          disabled={
                            blockReason !== null ||
                            !scannedDevice ||
                            props.isConnecting
                          }
                          onClick={() => {
                            if (scannedDevice) {
                              void quickConnect(scannedDevice, trustedDevice.alias);
                            }
                          }}
                        >
                          {isQuickConnecting && (
                            <span className="loading loading-spinner loading-xs" />
                          )}
                          {isQuickConnecting
                            ? t("overview.connecting")
                            : blockReason === "adapterUnavailable"
                              ? t("overview.presence.adapterUnavailable")
                              : blockReason === "offline"
                                ? t("overview.presence.offline")
                                : t("overview.quickConnect")}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
            {props.trustedWifiDevices.map((device) => {
              const trustedDeviceId = `wifi:${device.deviceId}`;
              const session = online.find(
                (candidate) => candidate.profile.trustedDeviceId === trustedDeviceId,
              );
              const presentation = identifyDevice(
                device.advertisedName,
                locale,
                device.profileId,
              );
              const connected = session !== undefined;
              // A trusted WiFi device that answers on the LAN is reachable even
              // when no session is open; without this it always read "offline".
              const presence: TrustedDevicePresence = connected
                ? "connected"
                : props.reachableWifiDeviceIds.includes(device.deviceId)
                  ? "online"
                  : "offline";
              const isQuickConnecting = quickConnectingId === trustedDeviceId;
              return (
                <article
                  key={trustedDeviceId}
                  className={`liquid-device-card group relative overflow-hidden rounded-xl border p-4 transition-[border-color,box-shadow,transform] ${
                    presence === "offline"
                      ? "border-base-300 bg-base-200/35"
                      : "border-primary/25 bg-base-100 hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md"
                  }`}
                >
                  <span
                    className={`absolute inset-y-0 left-0 w-1 ${
                      presence === "connected"
                        ? "bg-success"
                        : presence === "online"
                          ? "bg-info"
                          : "bg-base-300"
                    }`}
                  />
                  <div className="flex items-start gap-3">
                    <span className={`grid size-11 shrink-0 place-items-center rounded-xl ${presence === "offline" ? "bg-base-300/60 text-base-content/35" : "bg-primary/10 text-primary"}`}>
                      <DeviceTypeIcon type={presentation.type} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <h3 className="m-0 truncate text-sm font-extrabold">
                          {device.alias || presentation.displayName}
                        </h3>
                        <span
                          className={`badge badge-soft badge-sm shrink-0 ${
                            isQuickConnecting
                              ? "badge-primary"
                              : presence === "connected"
                              ? "badge-success"
                              : presence === "online"
                                ? "badge-info"
                                : "badge-ghost"
                          }`}
                        >
                          {isQuickConnecting
                            ? t("overview.connecting")
                            : t(`overview.presence.${presence}` as never)}
                        </span>
                      </div>
                      <p className="m-0 mt-1 truncate text-xs font-semibold text-base-content/45">
                        {device.productNumber ?? presentation.displayName}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-base-300/70 pt-3">
                    <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-base-content/40">
                      <AppIcon name="wifi" className="size-3.5 shrink-0" />
                      <span className="min-w-0">
                        {t("overview.lastConnected", {
                          time: formatLastConnected(device.lastConnectedAt),
                        })}
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        className="btn btn-ghost btn-sm btn-square text-error hover:bg-error/10"
                        type="button"
                        disabled={props.isConnecting}
                        aria-label={t("device.forget")}
                        title={t("device.forget")}
                        onClick={(event) => {
                          forgetTrigger.current = event.currentTarget;
                          setForgetError("");
                          setForgetCandidate({
                            trustedDeviceId,
                            alias: device.alias,
                            reopenDevices: false,
                          });
                        }}
                      >
                        <AppIcon name="trash" className="size-5" />
                      </button>
                      {presence === "connected" && session ? (
                        <button
                          className="btn btn-primary btn-sm gap-1.5"
                          type="button"
                          onClick={() => props.onOpenSession(session.profile.sessionId)}
                        >
                          {t("device.open")}
                          <AppIcon name="arrow" className="size-3.5" />
                        </button>
                      ) : (
                        <button
                          className={`btn btn-sm gap-1.5 ${
                            isQuickConnecting
                              ? "liquid-quick-connect-pending btn-primary"
                              : presence === "online"
                                ? "btn-primary"
                                : "btn-ghost"
                          }`}
                          type="button"
                          aria-busy={isQuickConnecting}
                          disabled={presence !== "online" || props.isConnecting}
                          onClick={() => void quickConnectWifi(device)}
                        >
                          {isQuickConnecting && (
                            <span className="loading loading-spinner loading-xs" />
                          )}
                          {isQuickConnecting
                            ? t("overview.connecting")
                            : presence === "online"
                              ? t("overview.quickConnect")
                              : t("overview.presence.offline")}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {props.sessions.length === 0 ? (
        <button
          className="liquid-empty-state group grid min-h-72 place-items-center rounded-2xl border border-dashed text-base-content/45 transition-colors hover:border-primary/40 hover:text-primary"
          type="button"
          onClick={openConnectionPage}
        >
          <span className="grid justify-items-center gap-3">
            <span className="grid size-16 place-items-center rounded-2xl bg-base-200 transition-colors group-hover:bg-primary/10">
              <AppIcon name="devices" className="size-8" />
            </span>
            <strong className="text-sm">{t("overview.emptyTitle")}</strong>
          </span>
        </button>
      ) : (
        <section className="grid gap-3">
          <h2 className="m-0 text-base font-extrabold">
            {t("overview.activeConnections")}
          </h2>
          <div className="grid grid-cols-1 justify-start gap-3 sm:grid-cols-[repeat(auto-fill,minmax(17rem,20rem))]">
            {props.sessions.map((session) => {
              const presentation = identifyDevice(
                session.profile.advertisedName,
                locale,
                session.profile.profileId,
              );
              const trustedDeviceId = session.profile.trustedDeviceId;
              const disconnecting = props.disconnectingSessionId === session.profile.sessionId;
              return (
                <article key={session.profile.sessionId} className="liquid-device-card rounded-2xl border border-base-300 bg-base-100 p-4 shadow-sm transition-[transform,border-color,box-shadow] hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md">
                  <div className="flex items-start gap-3">
                    <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <DeviceTypeIcon type={presentation.type} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h2 className="m-0 truncate text-base font-extrabold">{presentation.displayName}</h2>
                        <span className={statusBadge(session.profile.transport === "serial" ? "ok" : stateTones[session.summary.runState])}>{session.profile.transport === "serial" ? t("status.connected") : t(`device.state.${session.summary.runState}` as never)}</span>
                      </div>
                      <p className="m-0 mt-1 truncate text-xs font-semibold text-base-content/45">{session.profile.productNumber ?? presentation.displayName}</p>
                    </div>
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-base-200 pt-3">
                    <span className="truncate text-xs font-semibold text-base-content/40">{session.profile.transport === "serial" ? t("serial.label") : session.profile.transport === "wifi" ? "Wi-Fi" : t("status.bluetooth")}</span>
                    <div className="flex items-center gap-1">
                      <button
                        className="btn btn-ghost btn-sm btn-square"
                        type="button"
                        aria-label={t(disconnecting ? "device.disconnecting" : "device.disconnect")}
                        disabled={disconnecting}
                        onClick={() => props.onDisconnect(session.profile.sessionId)}
                      >
                        {disconnecting
                          ? <span className="loading loading-spinner loading-sm" />
                          : <AppIcon name="disconnect" className="size-5" />}
                      </button>
                      {trustedDeviceId && (
                        <button
                          className="btn btn-ghost btn-sm btn-square text-error hover:bg-error/10"
                          type="button"
                          aria-label={t("device.forget")}
                          onClick={(event) => {
                            forgetTrigger.current = event.currentTarget;
                            setForgetError("");
                            setForgetCandidate({
                              trustedDeviceId,
                              alias: session.profile.alias,
                              reopenDevices: false,
                            });
                          }}
                        >
                          <AppIcon name="trash" className="size-5" />
                        </button>
                      )}
                      <button className="btn btn-primary btn-sm btn-square" type="button" aria-label={t("device.open")} onClick={() => props.onOpenSession(session.profile.sessionId)}><AppIcon name="arrow" className="size-5" /></button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {adding && (
        <DesktopDialog returnFocus={addDeviceTrigger} className="connection-dialog" label={t("overview.addDevice")} onDismiss={closeConnectionPage} dismissDisabled={props.isConnecting || props.isWifiProvisioning || wifiOnboardingBusy}>
          <div className="connection-dialog-box modal-box p-0">
            <ConnectionPage
              onConnectSerial={async input => { const ok=await props.onConnectSerial(input); if(ok) closeConnectionPage(); return ok; }}
              initialPairingDevice={initialPairingDevice}
              connectionKind={props.connectionKind}
              hostCapabilities={hostCapabilities}
              devices={props.devices}
              currentWifiNetwork={props.currentWifiNetwork}
              isWifiNetworkLoading={props.isWifiNetworkLoading}
              isWifiProvisioning={props.isWifiProvisioning}
              isRefreshing={props.isRefreshing}
              isConnecting={props.isConnecting}
              connectionError={props.connectionError}
              onConnectionFlowReset={props.onConnectionFlowReset}
              onControllerBusyChange={setWifiOnboardingBusy}
              onKindChange={props.onKindChange}
              onConnectWifiDevice={props.onConnectWifiDevice}
              onConnectWifiOnboarding={props.onConnectWifiOnboarding}
              onConnectLanWifi={props.onConnectLanWifi}
              onConnectTrustedWifi={(deviceId) => {
                const device = props.trustedWifiDevices.find(
                  (candidate) => candidate.deviceId === deviceId,
                );
                return device ? props.onConnectTrustedWifi(device) : "failed";
              }}
              onConnectBluetooth={props.onConnectBluetooth}
              onRequestForget={(device) => {
                forgetTrigger.current = addDeviceTrigger.current;
                closeConnectionPage();
                setForgetError("");
                setForgetCandidate({
                  trustedDeviceId: device.peripheralId,
                  alias: device.alias ?? device.advertisedName,
                  reopenDevices: true,
                });
              }}
              onRefresh={props.onRefresh}
              onClose={closeConnectionPage}
            />
          </div>
          <button className="modal-backdrop cursor-default" type="button" disabled={props.isConnecting || props.isWifiProvisioning || wifiOnboardingBusy} aria-label={t("connection.close")} onClick={closeConnectionPage} />
        </DesktopDialog>
      )}

      {forgetCandidate && (
        <DesktopDialog returnFocus={forgetTrigger} label={t("device.forgetTitle")} dismissDisabled={isForgetting} onDismiss={() => { setForgetCandidate(null); if (forgetCandidate.reopenDevices) openConnectionPage(); }}>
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
                aria-busy={isForgetting}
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
                      void recordUiErrorDiagnosticEvent("deviceForget", error);
                      setForgetError(userFacingErrorText(locale, error, "deviceForget"));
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
        </DesktopDialog>
      )}
    </section>
  );
}
