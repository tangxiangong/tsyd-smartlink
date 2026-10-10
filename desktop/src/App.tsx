import { logError, logRuntime } from "$lib/runtime-log";
import DesktopSettings from "$lib/components/DesktopSettings";
import { connectSerial, disconnectSerial, listenSerialConnection, type SerialConnectInput } from "$lib/serial-client";
import { decodeInjectionFrame, decodeInjectionLogFrame } from "$lib/injection-protocol";
import { injectionPumpModelName } from "$lib/device-identification";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { notifySystem, SystemAlarmTracker } from "$lib/system-notifications";
import { loadNotificationSettings, saveNotificationSettings, type NotificationDeviceType, type NotificationLevel } from "$lib/notification-settings";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { Effect, getCurrentWindow } from "@tauri-apps/api/window";
import DeviceWorkspace from "$lib/components/DeviceWorkspace";
import DeviceTabRail from "$lib/components/DeviceTabRail";
import OverviewPage from "$lib/components/OverviewPage";
import RealtimeAlarmCenter from "$lib/components/RealtimeAlarmCenter";
import StatusBar from "$lib/components/StatusBar";
import { desktopPlatform, isSidebarShortcut, SIDEBAR_TOGGLE_EVENT } from "$lib/desktop-platform";
import {
  BlePairingPinRequiredError,
  BleStreamStartError,
  connectBleDevice,
  disconnectBleDevice,
  establishBleTelemetrySession,
  forgetBleDevice,
  getBleStatus,
  getCurrentWifiNetwork,
  listenBleConnectionState,
  listenBleLogEvent,
  listenBleStatus,
  listenBleStreamSample,
  listenBleTargets,
  loadTrustedBleDevices,
  loadBleLogStorage,
  scanBleDevices,
} from "$lib/ble-client";
import {
  initialConnectionFeedback,
  reduceConnectionFeedback,
} from "$lib/connection-feedback";
import {
  ConnectionAttemptEvents,
  restoreKnownSessionAfterFailedAttempt,
} from "$lib/connection-attempt-events";
import {
  WifiPairingPinRequiredError,
  WifiStreamStartError,
  disconnectWifiDevice,
  establishTrustedWifiTelemetrySession,
  establishWifiTelemetrySession,
  forgetTrustedWifiDevice,
  getWifiStatus,
  listenWifiConnectionState,
  listenWifiLogEvent,
  listenWifiStatus,
  listenWifiStreamSample,
  listenWifiTargets,
  loadWifiLogStorage,
  loadTrustedWifiDevices,
  scanTrustedWifiPresence,
  startWifiStream,
  trustWifiDevice,
} from "$lib/wifi-client";
import { createDeviceSession, deviceRegistry, reduceDeviceSession, refreshDeviceSession, type DeviceEvent, type DeviceProfile, type DeviceSession } from "$lib/device-kernel";
import { cprPulseOxReadings } from "$lib/device-modules/cpr";
import { canonicalDeviceName, infusionPumpModelName } from "$lib/device-identification";
import { decodeInfusionFrame, decodeInfusionLogFrame, INFUSION_STREAM_SAMPLE_OPCODE, type DeviceFrameEvent } from "$lib/infusion-protocol";
import { forgetTrustedDeviceConnections } from "$lib/forget-device";
import { resolveLocalizedText, translate, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import { listenSystemTheme } from "$lib/system-theme";
import {
  LOG_EXPORT_CHECKPOINT_CHANGED_EVENT,
  loadLogExportCheckpoint,
  logExportDeviceKey,
} from "$lib/log-export-checkpoint";
import {
  beginSessionClose,
  resolveSessionDisconnectMessage,
  type PendingSessionClose,
} from "$lib/session-close";
import {
  recordTelemetryDiagnosticEvent,
  recordUiErrorDiagnosticEvent,
  recordWifiSampleDiagnosticEvent,
} from "$lib/tauri-commands";
import { userFacingErrorText, type UserFacingErrorContext } from "$lib/user-facing-error";
import { reduceWifiConnectionState } from "$lib/wifi-connection-state";
import {
  coalesceTrustedWifiDevices,
  upsertTrustedWifiDevice,
} from "$lib/trusted-wifi-device-list";
import type {
  WifiOnboardingEndpoint,
  WifiOnboardingStartResult,
} from "$lib/wifi-onboarding-client";
import { WifiStreamHealth } from "$lib/wifi-stream-health";
import { InfusionStatusPoller } from "$lib/infusion-status-poller";
import {
  isBleConnectionTerminalState,
  type BleDevice,
  type BleStatusEvent,
  type ConnectionKind,
  type CurrentWifiNetwork,
  type LanWifiDevice,
  type LogStorageInfo,
  type PageKey,
  type SessionCloseReason,
  type ThemeMode,
  type TrustedBleDevice,
  type TrustedWifiDevice,
} from "$lib/types";

function upsertSession(sessions: DeviceSession[], session: DeviceSession) {
  const index = sessions.findIndex((item) => item.profile.sessionId === session.profile.sessionId);
  if (index < 0) return [...sessions, session];
  return sessions.map((item, itemIndex) => itemIndex === index ? session : item);
}

function createBootstrappedSession(
  profile: DeviceProfile,
  status: BleStatusEvent | null,
) {
  const session = createDeviceSession(profile, deviceRegistry);
  return status === null
    ? session
    : reduceDeviceSession(
      session,
      { type: "status", payload: status, receivedAt: new Date() },
      deviceRegistry,
    );
}

export default function App() {
  const { locale, t } = useI18n();
  const [activePage, setActivePage] = useState<PageKey>("overview");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const toggleSidebar = () => setSidebarCollapsed((value) => !value);
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [notificationSettings, setNotificationSettings] = useState(loadNotificationSettings);
  const [notificationSaveFailed, setNotificationSaveFailed] = useState(false);
  function changeNotificationSetting(device: NotificationDeviceType, level: NotificationLevel, enabled: boolean) {
    const next = { ...notificationSettings, [device]: { ...notificationSettings[device], [level]: enabled } };
    try {
      saveNotificationSettings(next);
      setNotificationSettings(next);
      setNotificationSaveFailed(false);
    } catch (error) {
      logError("notification.settings-save-failed", error);
      setNotificationSaveFailed(true);
    }
  }
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const visibleSessions = useMemo(
    () => sessions.filter((session) => session.connectionState !== "disconnected"),
    [sessions],
  );
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const allAlarmSources = useMemo(() => {
    return visibleSessions.filter(session => session.profile.transport !== "serial").map((session) => {
      const module = deviceRegistry.byId(session.moduleId);
      const snapshot = module?.alarms?.(session.moduleState, locale) ?? {
        logs: module?.logs(session.moduleState) ?? [],
        currentAlarm: null,
      };
      return {
        id: session.profile.sessionId,
        profileId: session.profile.profileId,
        deviceName: session.profile.alias,
        ...snapshot,
      };
    });
  }, [locale, visibleSessions]);
  const alarmSources = useMemo(() => activePage !== "device"
    ? allAlarmSources
    : allAlarmSources.filter((source) => source.id === activeSessionId),
  [activePage, activeSessionId, allAlarmSources]);
  const systemAlarmTracker = useRef(new SystemAlarmTracker());
  useEffect(() => {
    for (const { deviceName, alarm } of systemAlarmTracker.current.update(allAlarmSources, notificationSettings)) {
      void notifySystem({
        title: `${deviceName} · ${t(alarm.level === "ERROR" ? "realtime.faultLabel" : "realtime.warning")}`,
        body: alarm.summary,
      });
    }
  }, [allAlarmSources, notificationSettings, t]);
  const [selectedKind, setSelectedKind] = useState<ConnectionKind>("bluetooth");
  const [bluetoothDevices, setBluetoothDevices] = useState<BleDevice[]>([]);
  const [trustedDevices, setTrustedDevices] = useState<TrustedBleDevice[]>([]);
  const [trustedWifiDevices, setTrustedWifiDevices] = useState<TrustedWifiDevice[]>([]);
  const [reachableWifiDeviceIds, setReachableWifiDeviceIds] = useState<string[]>([]);
  const [wifiPresenceError, setWifiPresenceError] = useState("");
  const [currentWifiNetwork, setCurrentWifiNetwork] = useState<CurrentWifiNetwork | null>(null);
  const [isWifiNetworkLoading, setIsWifiNetworkLoading] = useState(false);
  const [isWifiProvisioning, setIsWifiProvisioning] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [disconnectingSessionId, setDisconnectingSessionId] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState("");
  const [connectionFeedback, dispatchConnectionFeedback] = useReducer(
    reduceConnectionFeedback,
    initialConnectionFeedback,
  );
  const connectionFeedbackGenerationRef = useRef(0);
  const bluetoothScanRequestIdRef = useRef(0);
  const connectingRef = useRef(false);
  const selectedKindRef = useRef<ConnectionKind>(selectedKind);
  const localeRef = useRef(locale);
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  const knownSessionIdsRef = useRef(new Set<string>());
  const connectionAttemptEventsRef = useRef(new ConnectionAttemptEvents<DeviceEvent>());
  const wifiStreamHealthRef = useRef(new WifiStreamHealth());
  const infusionStatusPollerRef = useRef(new InfusionStatusPoller(
    (profile) => profile.transport === "wifi"
      ? getWifiStatus(profile.address)
      : getBleStatus(profile.address),
    (error, profile) => {
      void recordUiErrorDiagnosticEvent(
        profile.transport === "wifi" ? "wifiConnect" : "bluetoothConnect",
        error,
      );
    },
  ));
  const wifiPulseOxTraceRef = useRef(new Map<string, string>());
  const displayedPulseOxRef = useRef(new Map<string, ReturnType<typeof cprPulseOxReadings>>());
  const pendingSessionCloseRef = useRef(
    new Map<string, PendingSessionClose>(),
  );

  const effectiveTheme = useMemo(
    () => (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark" ? "cpr-dark" : "cpr-light",
    [themeMode, systemPrefersDark],
  );

  useEffect(() => {
    const root = document.documentElement;
    const updateFocus = () => { root.dataset.windowFocused = String(document.hasFocus()); };
    updateFocus();
    window.addEventListener("focus", updateFocus);
    window.addEventListener("blur", updateFocus);
    return () => {
      window.removeEventListener("focus", updateFocus);
      window.removeEventListener("blur", updateFocus);
      delete root.dataset.windowFocused;
    };
  }, []);

  useEffect(() => {
    const platform = desktopPlatform();
    function toggleWithShortcut(event: KeyboardEvent) {
      if (platform === "macos" && document.documentElement.dataset.nativeMenuReady) return;
      if (document.querySelector("dialog[open]")) return;
      if (!isSidebarShortcut(event, platform)) return;
      event.preventDefault();
      setSidebarCollapsed((value) => !value);
    }
    const toggle = () => setSidebarCollapsed((value) => !value);
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, toggle);
    window.addEventListener("keydown", toggleWithShortcut);
    return () => {
      window.removeEventListener(SIDEBAR_TOGGLE_EVENT, toggle);
      window.removeEventListener("keydown", toggleWithShortcut);
    };
  }, []);

  useEffect(() => {
    return listenSystemTheme(setSystemPrefersDark);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", effectiveTheme);
  }, [effectiveTheme]);

  useEffect(() => {
    if (!isTauri()) return;
    // Match the native material and title bar to the user's theme selection.
    // null releases the override so the OS can drive system mode again.
    void getCurrentWindow().setTheme(themeMode === "system" ? null : themeMode)
      .catch((error) => recordUiErrorDiagnosticEvent("general", error));
  }, [themeMode]);

  useEffect(() => {
    if (document.documentElement.dataset.nativeWindowMaterial !== "windows") return;
    // Windows 10's Acrylic does not tint itself to match the app theme.
    // Windows 11's system backdrop ignores this tint and follows setTheme.
    void getCurrentWindow().setEffects({
      effects: [Effect.Mica, Effect.Acrylic],
      color: effectiveTheme === "cpr-dark" ? [32, 32, 32, 220] : [243, 243, 243, 210],
    }).catch((error) => recordUiErrorDiagnosticEvent("general", error));
  }, [effectiveTheme]);

  useEffect(() => {
    selectedKindRef.current = selectedKind;
  }, [selectedKind]);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    if (selectedKind === "wifi") void refreshCurrentWifiNetwork();
  }, [selectedKind]);

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    const removeFinishedOfflineExports = () => {
      setSessions((current) => {
        const next = current.filter((session) => (
          session.connectionState !== "disconnected" || hasLogExportCheckpoint(session.profile)
        ));
        return next.length === current.length ? current : next;
      });
    };
    window.addEventListener(LOG_EXPORT_CHECKPOINT_CHANGED_EVENT, removeFinishedOfflineExports);
    return () => window.removeEventListener(LOG_EXPORT_CHECKPOINT_CHANGED_EVENT, removeFinishedOfflineExports);
  }, []);

  function dispatch(sessionId: string, event: DeviceEvent) {
    if (connectionAttemptEventsRef.current.capture(sessionId, event)) return true;
    if (!knownSessionIdsRef.current.has(sessionId)) {
      return false;
    }
    setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? reduceDeviceSession(session, event, deviceRegistry) : session));
    return true;
  }

  function loadLogStorageInto(
    sessionId: string,
    load: () => Promise<LogStorageInfo>,
    transportLabel: string,
  ) {
    dispatch(sessionId, {
      type: "log-storage",
      payload: { status: "loading", info: null },
      receivedAt: new Date(),
    });
    void load()
      .then((info) => dispatch(sessionId, {
        type: "log-storage",
        payload: { status: "ready", info },
        receivedAt: new Date(),
      }))
      .catch((error) => {
        void recordUiErrorDiagnosticEvent("logStorage", error);

        dispatch(sessionId, {
          type: "log-storage",
          payload: { status: "failed", info: null },
          receivedAt: new Date(),
        });
      });
  }

  function registerSession(session: DeviceSession, generation: number) {
    const sessionId = session.profile.sessionId;
    knownSessionIdsRef.current.add(sessionId);
    infusionStatusPollerRef.current.register(session.profile, Date.now());
    const pending = connectionAttemptEventsRef.current.commit(sessionId, generation);
    const hydrated = pending.reduce(
      (current, event) => reduceDeviceSession(current, event, deviceRegistry),
      session,
    );
    const connectedDeviceKey = profileLogExportDeviceKey(hydrated.profile);
    setSessions((current) => upsertSession(
      current.filter((item) => (
        item.profile.sessionId === sessionId ||
        item.connectionState !== "disconnected" ||
        profileLogExportDeviceKey(item.profile) !== connectedDeviceKey
      )),
      hydrated,
    ));
  }

  function unregisterSession(sessionId: string) {
    infusionStatusPollerRef.current.remove(sessionId);
    knownSessionIdsRef.current.delete(sessionId);
    connectionAttemptEventsRef.current.remove(sessionId);
    wifiStreamHealthRef.current.remove(sessionId);
    wifiPulseOxTraceRef.current.delete(sessionId);
    displayedPulseOxRef.current.delete(sessionId);
    pendingSessionCloseRef.current.delete(sessionId);
  }

  function sessionCloseText(reason: SessionCloseReason | null | undefined, closing: boolean) {
    switch (reason) {
      case "shutdown": return translate(localeRef.current, "connection.sessionClosed.shutdown");
      case "bluetoothDisabled": return translate(localeRef.current, "connection.sessionClosed.bluetoothDisabled");
      case "wifiDisabled": return translate(localeRef.current, "connection.sessionClosed.wifiDisabled");
      case "radioRestart": return translate(localeRef.current, "connection.sessionClosed.radioRestart");
      case "linkLost": return translate(localeRef.current, "connection.sessionClosed.linkLost");
      default: return translate(localeRef.current, closing ? "connection.sessionClosing" : "connection.sessionClosed");
    }
  }

  function terminateRemoteSession(
    sessionId: string,
    reason: SessionCloseReason | null | undefined,
  ) {
    const pendingClose = pendingSessionCloseRef.current.get(sessionId);
    const resolvedMessage = resolveSessionDisconnectMessage(
      pendingClose,
      sessionCloseText(reason, false),
    );
    unregisterSession(sessionId);
    setSessions((current) => current.flatMap((session) => {
      if (session.profile.sessionId !== sessionId) return [session];
      return hasLogExportCheckpoint(session.profile)
        ? [{ ...session, connectionState: "disconnected" as const }]
        : [];
    }));
    if (activeSessionIdRef.current === sessionId) {
      activeSessionIdRef.current = null;
      setActiveSessionId(null);
      setActivePage("overview");
    }
    setSessionNotice(resolvedMessage);
    void refresh();
  }

  function noteRemoteClosing(
    sessionId: string,
    reason: SessionCloseReason | null | undefined,
  ) {
    infusionStatusPollerRef.current.remove(sessionId);
    const resolvedMessage = sessionCloseText(reason, true);
    pendingSessionCloseRef.current.set(
      sessionId,
      beginSessionClose(resolvedMessage),
    );
    setSessionNotice(resolvedMessage);
  }

  useEffect(() => {
    if (!sessionNotice) return;
    const timer = window.setTimeout(() => setSessionNotice(""), 4_000);
    return () => window.clearTimeout(timer);
  }, [sessionNotice]);

  function resetConnectionFeedback() {
    const generation = connectionFeedbackGenerationRef.current + 1;
    connectionFeedbackGenerationRef.current = generation;
    dispatchConnectionFeedback({ type: "reset", generation });
    return generation;
  }

  function reportConnectionError(
    generation: number,
    message: LocalizedText,
  ) {
    dispatchConnectionFeedback({
      type: "report",
      generation,
      source: "connection-flow",
      message,
    });
  }

  function presentError(error: unknown, context: UserFacingErrorContext) {
    void recordUiErrorDiagnosticEvent(context, error);
    return userFacingErrorText(localeRef.current, error, context);
  }

  function restartWifiStreamIfDue(sessionId: string, endpoint: string | null) {
    if (endpoint === null) return;
    void startWifiStream(endpoint)
      .catch((error) => {
        void recordUiErrorDiagnosticEvent("wifiConnect", error);

      })
      .finally(() => wifiStreamHealthRef.current.finishRestart(sessionId));
  }

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    async function subscribe() {
      try {
        const listeners = await Promise.all([
          listen<DeviceFrameEvent>("device-frame", ({ payload }) => {
            const injection = decodeInjectionFrame(payload);
            if (injection) {
              const receivedAt = new Date();
              const routed = dispatch(payload.sessionId, { type: "injection", payload: injection, receivedAt });
              if (routed && payload.opcode === INFUSION_STREAM_SAMPLE_OPCODE)
                wifiStreamHealthRef.current.observeSample(payload.sessionId, receivedAt.getTime());
            }
            const decoded = decodeInfusionFrame(payload);
            if (decoded) {
              const receivedAt = new Date();
              const routed = dispatch(payload.sessionId, {
                type: "infusion",
                payload: decoded,
                receivedAt,
              });
              // 输液泵样本走通用帧事件，也必须更新推流健康状态。
              if (routed && payload.opcode === INFUSION_STREAM_SAMPLE_OPCODE) {
                wifiStreamHealthRef.current.observeSample(payload.sessionId, receivedAt.getTime());
              }
            }
            const log = decodeInjectionLogFrame(payload, payload.sessionId) ?? decodeInfusionLogFrame(payload);
            if (log) dispatch(payload.sessionId, { type: "log", payload: log, receivedAt: new Date() });
          }),
          listenBleStatus((payload) => {
            const receivedAt = new Date();
            if (!dispatch(payload.sessionId, { type: "status", payload, receivedAt })) return;
            const endpoint = wifiStreamHealthRef.current.observeStatus(
              payload.sessionId,
              receivedAt.getTime(),
            );
            restartWifiStreamIfDue(payload.sessionId, endpoint);
          }),
          listenBleTargets((payload) => dispatch(payload.sessionId, { type: "targets", payload, receivedAt: new Date() })),
          listenBleStreamSample((payload) => {
            const receivedAt = new Date();
            if (!dispatch(payload.sessionId, { type: "sample", payload, receivedAt })) return;
            wifiStreamHealthRef.current.observeSample(payload.sessionId, receivedAt.getTime());
          }),
          listenBleLogEvent((payload) => dispatch(payload.sessionId, { type: "log", payload, receivedAt: new Date() })),
          listenWifiStatus((payload) => {
            const receivedAt = new Date();
            if (!dispatch(payload.sessionId, { type: "status", payload, receivedAt })) return;
            const endpoint = wifiStreamHealthRef.current.observeStatus(
              payload.sessionId,
              receivedAt.getTime(),
            );
            restartWifiStreamIfDue(payload.sessionId, endpoint);
          }),
          listenWifiTargets((payload) => dispatch(payload.sessionId, { type: "targets", payload, receivedAt: new Date() })),
          listenWifiStreamSample((payload) => {
            const receivedAt = new Date();
            const routed = dispatch(payload.sessionId, { type: "sample", payload, receivedAt });
            const signature = `${payload.spo2Percent ?? "null"}:${payload.pulseRateBpm ?? "null"}:${routed}`;
            if (wifiPulseOxTraceRef.current.get(payload.sessionId) !== signature) {
              wifiPulseOxTraceRef.current.set(payload.sessionId, signature);
              void recordWifiSampleDiagnosticEvent({
                sessionId: payload.sessionId,
                stage: "received",
                routed,
                spo2Percent: payload.spo2Percent,
                pulseRateBpm: payload.pulseRateBpm,
              });
            }
            if (!routed) return;
            wifiStreamHealthRef.current.observeSample(payload.sessionId, receivedAt.getTime());
          }),
          listenWifiLogEvent((payload) => dispatch(payload.sessionId, { type: "log", payload, receivedAt: new Date() })),
          listenBleConnectionState((event) => {
            if (!event.peripheralId) return;
            const sessionId = `ble:${event.peripheralId}`;
            if (event.state === "closing") {
              if (knownSessionIdsRef.current.has(sessionId)) {
                noteRemoteClosing(sessionId, event.reason);
              }
              return;
            }
            if (isBleConnectionTerminalState(event.state)) {
              if (!knownSessionIdsRef.current.has(sessionId)) return;
              terminateRemoteSession(sessionId, event.reason);
              return;
            }
            setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? {
              ...session,
              connectionState:
                event.state === "error"
                  ? "failed"
                  : event.state === "closing"
                    ? session.connectionState
                    : event.state,
            } : session));
            if (event.state === "error") {
              const visibleError = presentError(
                event.message ?? "Bluetooth session error",
                "bluetoothConnect",
              );
              dispatchConnectionFeedback({
                type: "report",
                generation: connectionFeedbackGenerationRef.current,
                source: "session",
                message: visibleError,
              });
            }
          }),
          listenWifiConnectionState((event) => {
            if (!event.endpoint) return;
            const sessionId = `wifi:${event.endpoint}`;
            if (event.state === "closing") {
              if (knownSessionIdsRef.current.has(sessionId)) {
                noteRemoteClosing(sessionId, event.reason);
              }
              return;
            }
            if (event.state === "disconnected") {
              if (!knownSessionIdsRef.current.has(sessionId)) return;
              terminateRemoteSession(sessionId, event.reason);
              return;
            }
            setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? {
              ...session,
              connectionState: reduceWifiConnectionState(session.connectionState, event),
            } : session));
            if (event.state === "warning") {
              logRuntime("telemetry.frame.ignored", { message: event.message }, { sessionId, transport: "wifi" }, "WARN");
              return;
            }
            if (event.state === "error") {
              const visibleError = presentError(
                event.message ?? "Wi-Fi session error",
                "wifiConnect",
              );
              dispatchConnectionFeedback({
                type: "report",
                generation: connectionFeedbackGenerationRef.current,
                source: "session",
                message: visibleError,
              });
            }
          }),
        ]);
        if (disposed) listeners.forEach((unlisten) => unlisten());
        else unlisteners.push(...listeners);
      } catch (error) {
        void recordUiErrorDiagnosticEvent("general", error);

      }
    }
    void subscribe();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    for (const session of sessions) {
      if (session.profile.transport !== "wifi") continue;
      const sessionId = session.profile.sessionId;
      const previous = displayedPulseOxRef.current.get(sessionId);
      const current = cprPulseOxReadings(session.moduleState);
      displayedPulseOxRef.current.set(sessionId, current);
      if (previous !== undefined && previous !== null && current === null) {
        void recordWifiSampleDiagnosticEvent({
          sessionId,
          stage: "stale-cleared",
          spo2Percent: previous.spo2Percent,
          pulseRateBpm: previous.pulseRateBpm,
        });
      }
    }
  }, [sessions]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const receivedAt = new Date();
      infusionStatusPollerRef.current.poll(receivedAt.getTime());
      for (const sessionId of knownSessionIdsRef.current) {
        restartWifiStreamIfDue(
          sessionId,
          wifiStreamHealthRef.current.poll(sessionId, receivedAt.getTime()),
        );
      }
      setSessions((current) => current.map((session) => {
        if (session.profile.transport !== "wifi") return session;
        return refreshDeviceSession(session, receivedAt, deviceRegistry);
      }));
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  function navigate(page: PageKey) {
    setActivePage(page);
  }

  function openSession(sessionId: string) {
    activeSessionIdRef.current = sessionId;
    setActiveSessionId(sessionId);
    setActivePage("device");
  }

  async function refresh() {
    const feedbackGeneration = resetConnectionFeedback();
    const requestId = bluetoothScanRequestIdRef.current + 1;
    bluetoothScanRequestIdRef.current = requestId;
    setIsRefreshing(true);
    try {
      const trustedDevicesRequest = loadTrustedBleDevices().then((devices) => {
        if (requestId === bluetoothScanRequestIdRef.current) {
          setTrustedDevices(devices);
        }
      });
      const trustedWifiDevicesRequest = loadTrustedWifiDevices().then((devices) => {
        if (requestId === bluetoothScanRequestIdRef.current) {
          setTrustedWifiDevices(coalesceTrustedWifiDevices(devices));
        }
      });
      // Presence for the WiFi cards. A probe that answers "nothing reachable" is
      // a normal result, but a probe that throws is a bug or a missing backend
      // command — surface that instead of dressing it up as "offline".
      const lanPresenceRequest = scanTrustedWifiPresence()
        .then((deviceIds) => {
          if (requestId === bluetoothScanRequestIdRef.current) {
            setReachableWifiDeviceIds(deviceIds);
            setWifiPresenceError("");
          }
        })
        .catch((error) => {
          if (requestId !== bluetoothScanRequestIdRef.current) return;
          setReachableWifiDeviceIds([]);
          setWifiPresenceError(presentError(error, "wifiPresence"));
        });
      const [devices] = await Promise.all([
        scanBleDevices(),
        trustedDevicesRequest,
        trustedWifiDevicesRequest,
        lanPresenceRequest,
        selectedKindRef.current === "wifi"
          ? refreshCurrentWifiNetwork(feedbackGeneration)
          : Promise.resolve(),
      ]);
      if (requestId === bluetoothScanRequestIdRef.current) setBluetoothDevices(devices);
    } catch (error) {
      if (requestId === bluetoothScanRequestIdRef.current) {
        reportConnectionError(
          feedbackGeneration,
          presentError(error, "bluetoothScan"),
        );
      }
    } finally {
      if (requestId === bluetoothScanRequestIdRef.current) setIsRefreshing(false);
    }
  }

  async function refreshCurrentWifiNetwork(
    feedbackGeneration = resetConnectionFeedback(),
  ) {
    setIsWifiNetworkLoading(true);
    try {
      const network = await getCurrentWifiNetwork();
      setCurrentWifiNetwork(network);
    } catch (error) {
      setCurrentWifiNetwork(null);
      reportConnectionError(
        feedbackGeneration,
        presentError(error, "wifiNetwork"),
      );
    } finally {
      setIsWifiNetworkLoading(false);
    }
  }

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenSerialConnection(sessionId => {
      if (!knownSessionIdsRef.current.has(sessionId)) return;
      terminateRemoteSession(sessionId, "linkLost");
    }).then(fn => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(error => logError("serial.listener.failed", error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  async function connectSerialDevice(input: SerialConnectInput) {
    if (connectingRef.current) return false;
    connectingRef.current = true;
    setIsConnecting(true);
    const feedback = resetConnectionFeedback();
    try {
      const connected = await connectSerial(input);
      const profile: DeviceProfile = {
        sessionId: `serial:${connected.id}`,
        transport: "serial",
        address: connected.id,
        trustedDeviceId: null,
        alias: `${connected.productNumber} · ${connected.portName}`,
        advertisedName: connected.productNumber,
        protocolVersion: "TSH1",
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const generation = connectionAttemptEventsRef.current.begin(profile.sessionId);
      registerSession(createDeviceSession(profile, deviceRegistry), generation);
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      return true;
    } catch (error) {
      reportConnectionError(feedback, userFacingErrorText(localeRef.current, error, "general"));
      return false;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  function changeConnectionKind(kind: ConnectionKind) {
    selectedKindRef.current = kind;
    setSelectedKind(kind);
    resetConnectionFeedback();
  }

  async function connectWifi(
    host: string,
    port: number,
    retryUntilReady = false,
    trustedDevice?: Pick<BleDevice, "peripheralId" | "advertisedName" | "alias">,
    control?: {
      feedbackGeneration?: number;
      manageBusy?: boolean;
      isCancelled?: () => boolean;
      displayName?: string;
      trustedWifi?: {
        deviceId?: string;
        advertisedName: string;
        alias: string;
        profileId?: number;
      };
      pairingPin?: string;
      rememberTrust?: boolean;
      profileId?: number;
    },
  ) {
    const manageBusy = control?.manageBusy ?? true;
    if (manageBusy && connectingRef.current) return false;
    const feedbackGeneration =
      control?.feedbackGeneration ?? resetConnectionFeedback();
    const isCancelled = control?.isCancelled ?? (() => false);
    if (manageBusy) {
      connectingRef.current = true;
      setIsConnecting(true);
    }
    let connectionAttempt: {
      sessionId: string;
      generation: number;
      wasKnown: boolean;
    } | null = null;
    let connectedEndpoint: string | null = null;
    try {
      let bootstrap: Awaited<ReturnType<typeof establishWifiTelemetrySession>> | undefined;
      let lastError: unknown;
      const attempts = retryUntilReady ? 8 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
        const sessionId = `wifi:${host.trim()}:${port}`;
        wifiStreamHealthRef.current.remove(sessionId);
        const wasKnown = knownSessionIdsRef.current.has(sessionId);
        const generation = connectionAttemptEventsRef.current.begin(sessionId);
        void recordTelemetryDiagnosticEvent({
          endpoint: `${host.trim()}:${port}`,
          attempt: attempt + 1,
          maxAttempts: attempts,
          outcome: "started",
        });
        try {
          bootstrap = await establishWifiTelemetrySession({
            host,
            port,
            pairingPin: control?.pairingPin,
            profileId: control?.profileId,
          });
          void recordTelemetryDiagnosticEvent({
            endpoint: `${host.trim()}:${port}`,
            attempt: attempt + 1,
            maxAttempts: attempts,
            outcome: "succeeded",
          });
          connectedEndpoint = bootstrap.connected.endpoint;
          connectionAttempt = { sessionId, generation, wasKnown };
          break;
        } catch (error) {
          void recordTelemetryDiagnosticEvent({
            endpoint: `${host.trim()}:${port}`,
            attempt: attempt + 1,
            maxAttempts: attempts,
            outcome: "failed",
            rawError: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          });
          connectionAttemptEventsRef.current.cancel(sessionId, generation);
          restoreKnownSessionAfterFailedAttempt(
            knownSessionIdsRef.current,
            sessionId,
            wasKnown,
          );
          wifiStreamHealthRef.current.remove(sessionId);
          lastError = error;
          const message = error instanceof Error ? error.message : String(error);
          if (/配对|PIN|认证/.test(message)) {
            break;
          }
          if (attempt + 1 < attempts) {
            await new Promise((resolve) => window.setTimeout(resolve, 750));
            if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
          }
        }
      }
      if (!bootstrap || connectionAttempt === null) {
        throw lastError ?? new Error("无法连接 Wi-Fi 设备");
      }
      const { connected, status } = bootstrap;
      if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
      const trustedWifi = control?.trustedWifi && control.rememberTrust
        ? await trustWifiDevice({
          deviceId: control.trustedWifi.deviceId,
          advertisedName: connected.productNumber ?? connected.model,
          alias: control.trustedWifi.alias,
          endpoint: connected.endpoint,
          productNumber: connected.productNumber,
          profileId: control.trustedWifi.profileId ?? connected.profileId,
          lastConnectedAt: new Date().toISOString(),
          pairingPin: control.pairingPin,
        })
        : null;
      if (trustedWifi) {
        setTrustedWifiDevices((current) =>
          upsertTrustedWifiDevice(current, trustedWifi),
        );
      }
      const profile: DeviceProfile = {
        sessionId: `wifi:${connected.endpoint}`,
        transport: "wifi",
        address: connected.endpoint,
        trustedDeviceId: trustedWifi ? `wifi:${trustedWifi.deviceId}` : null,
        alias:
          trustedWifi?.alias ??
          trustedDevice?.alias ??
          trustedDevice?.advertisedName ??
          connected.productNumber ??
          control?.displayName ??
          connected.endpoint,
        advertisedName:
          connected.productNumber ?? connected.model,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      if (profile.sessionId !== connectionAttempt.sessionId) {
        connectionAttemptEventsRef.current.cancel(
          connectionAttempt.sessionId,
          connectionAttempt.generation,
        );
        throw new Error("Wi-Fi 会话地址与连接结果不一致");
      }
      if (isCancelled()) throw new Error("已取消 Wi-Fi 配网");
      registerSession(session, connectionAttempt.generation);
      connectionAttempt = null;
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(profile.sessionId, () => loadWifiLogStorage(connected.endpoint), "WiFi");
      }
      return true;
    } catch (error) {
      if (connectionAttempt !== null) {
        connectionAttemptEventsRef.current.cancel(
          connectionAttempt.sessionId,
          connectionAttempt.generation,
        );
        restoreKnownSessionAfterFailedAttempt(
          knownSessionIdsRef.current,
          connectionAttempt.sessionId,
          connectionAttempt.wasKnown,
        );
        wifiStreamHealthRef.current.remove(connectionAttempt.sessionId);
      }
      if (connectedEndpoint !== null) {
        try {
          await disconnectWifiDevice(connectedEndpoint);
        } catch {
          // The failed bootstrap may already have closed the transport.
        }
      }
      if (!isCancelled()) {
        const visibleError = presentError(error, "wifiConnect");
        reportConnectionError(
          feedbackGeneration,
          error instanceof WifiStreamStartError
            ? { key: "connection.streamUnavailable" }
            : visibleError,
        );
      }
      return false;
    } finally {
      if (manageBusy) {
        connectingRef.current = false;
        setIsConnecting(false);
      }
    }
  }

  async function connectWifiDevice(
    target: BleDevice,
    alias: string,
    pairingPin?: string,
  ) {
    if (connectingRef.current) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    connectingRef.current = true;
    setIsConnecting(true);
    let connectedPeripheralId: string | null = null;
    try {
      const lastConnectedAt = new Date().toISOString();
      // Onboarding transport only: this hop carries WiFi credentials and is torn
      // down again, so it leaves no Bluetooth trust behind and always needs the
      // PIN the user just entered.
      const connected = await connectBleDevice({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt,
        pairingPin,
        rememberTrust: false,
        telemetrySession: false,
      });
      connectedPeripheralId = connected.peripheralId;
      connectedPeripheralId = null;
      return "connected" as const;
    } catch (error) {
      if (connectedPeripheralId) {
        try {
          await disconnectBleDevice(connectedPeripheralId);
        } catch {
          // Best-effort cleanup after a failed WiFi pairing attempt.
        }
      }
      if (error instanceof BlePairingPinRequiredError) {
        resetConnectionFeedback();
        return "pairing-required" as const;
      }
      reportConnectionError(
        feedbackGeneration,
        presentError(error, "wifiConnect"),
      );
      return "failed" as const;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function connectOnboardedWifi(
    endpoint: WifiOnboardingEndpoint,
    result: WifiOnboardingStartResult,
    isCancelled: () => boolean,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) {
    const trustedDevice = result.sourcePeripheralId
      ? bluetoothDevices.find(
        (device) => device.peripheralId === result.sourcePeripheralId,
      )
      : undefined;
    return connectWifi(
      endpoint.host,
      endpoint.port,
      true,
      trustedDevice,
      {
        displayName: alias,
        isCancelled,
        trustedWifi: {
          advertisedName: result.advertisedName,
          alias,
        },
        pairingPin,
        rememberTrust,
        profileId: injectionPumpModelName(result.advertisedName) ? 3 : infusionPumpModelName(result.advertisedName) ? 2 : 1,
      },
    );
  }

  async function connectLanWifi(
    target: LanWifiDevice,
    alias: string,
    pairingPin: string,
    rememberTrust: boolean,
  ) {
    const separator = target.endpoint.lastIndexOf(":");
    const port = Number(target.endpoint.slice(separator + 1));
    if (separator <= 0 || !Number.isInteger(port) || port <= 0) {
      reportConnectionError(resetConnectionFeedback(), { key: "error.wifiConnect" });
      return false;
    }
    const existingTrust = coalesceTrustedWifiDevices(trustedWifiDevices).find(
      (device) =>
        (target.productNumber !== null &&
          device.productNumber === target.productNumber) ||
        (target.productNumber === null &&
          device.productNumber === null &&
          device.endpoint === target.endpoint),
    );
    return connectWifi(
      target.endpoint.slice(0, separator),
      port,
      true,
      undefined,
      {
        displayName: alias,
        pairingPin,
        rememberTrust,
        profileId: target.profileId,
        trustedWifi: {
          deviceId: existingTrust?.deviceId ?? target.deviceId,
          advertisedName: canonicalDeviceName(
            target.advertisedName,
            target.profileId,
          ),
          alias,
          profileId: target.profileId,
        },
      },
    );
  }

  async function connectTrustedWifi(target: TrustedWifiDevice) {
    if (connectingRef.current) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    connectingRef.current = true;
    setIsConnecting(true);
    let connectedEndpoint: string | null = null;
    const attempt = { sessionId: "", generation: 0 };
    try {
      const bootstrap = await establishTrustedWifiTelemetrySession(target.deviceId, undefined, (connected) => {
        // The saved address may have changed; buffer against the resolved endpoint.
        attempt.sessionId = `wifi:${connected.endpoint}`;
        attempt.generation = connectionAttemptEventsRef.current.begin(attempt.sessionId);
        wifiStreamHealthRef.current.remove(attempt.sessionId);
      });
      const { connected, status } = bootstrap;
      connectedEndpoint = connected.endpoint;
      const refreshedTrust = await trustWifiDevice({
        deviceId: target.deviceId,
        advertisedName: connected.productNumber ?? connected.model,
        alias: target.alias,
        endpoint: connected.endpoint,
        productNumber: connected.productNumber,
        profileId: target.profileId ?? connected.profileId,
        lastConnectedAt: new Date().toISOString(),
      });
      const profile: DeviceProfile = {
        sessionId: `wifi:${connected.endpoint}`,
        transport: "wifi",
        address: connected.endpoint,
        trustedDeviceId: `wifi:${refreshedTrust.deviceId}`,
        alias: refreshedTrust.alias,
        advertisedName: refreshedTrust.advertisedName,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      registerSession(session, attempt.generation);
      setTrustedWifiDevices((current) =>
        upsertTrustedWifiDevice(current, refreshedTrust),
      );
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(profile.sessionId, () => loadWifiLogStorage(connected.endpoint), "WiFi");
      }
      return "connected" as const;
    } catch (error) {
      connectionAttemptEventsRef.current.cancel(attempt.sessionId, attempt.generation);
      wifiStreamHealthRef.current.remove(attempt.sessionId);
      if (connectedEndpoint !== null) {
        try {
          await disconnectWifiDevice(connectedEndpoint);
        } catch {
          // The failed bootstrap may already have closed the transport.
        }
      }
      if (error instanceof WifiPairingPinRequiredError) {
        reportConnectionError(feedbackGeneration, presentError(error, "wifiConnect"));
        return "pairing-required" as const;
      }
      const visibleError = presentError(error, "wifiConnect");
      reportConnectionError(
        feedbackGeneration,
        error instanceof WifiStreamStartError
          ? { key: "connection.streamUnavailable" }
          : visibleError,
      );
      return "failed" as const;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function connectBluetooth(
    target: BleDevice,
    alias: string,
    pairingPin: string | undefined,
    rememberTrust: boolean,
  ) {
    if (connectingRef.current) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
    const pendingSessionId = `ble:${target.peripheralId}`;
    const wasKnown = knownSessionIdsRef.current.has(pendingSessionId);
    const connectionGeneration = connectionAttemptEventsRef.current.begin(pendingSessionId);
    connectingRef.current = true;
    setIsConnecting(true);
    try {
      const lastConnectedAt = new Date().toISOString();
      const { connected, status } = await establishBleTelemetrySession({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt,
        pairingPin,
        rememberTrust,
      });
      const profile: DeviceProfile = {
        sessionId: `ble:${connected.peripheralId}`,
        transport: "bluetooth",
        address: connected.peripheralId,
        trustedDeviceId: rememberTrust ? connected.peripheralId : null,
        alias: connected.alias,
        advertisedName: connected.advertisedName,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = createBootstrappedSession(profile, status);
      if (profile.sessionId !== pendingSessionId) {
        throw new Error("蓝牙会话地址与连接结果不一致");
      }
      registerSession(session, connectionGeneration);
      setBluetoothDevices((current) => current.map((device) =>
        device.peripheralId === connected.peripheralId
          ? { ...device, alias: connected.alias, lastConnected: true, trusted: rememberTrust }
          : device,
      ));
      if (rememberTrust) {
        setTrustedDevices((current) => [
          {
            peripheralId: connected.peripheralId,
            advertisedName: connected.advertisedName,
            alias: connected.alias,
            lastConnectedAt,
            trusted: true,
          },
          ...current.filter((device) => device.peripheralId !== connected.peripheralId),
        ]);
      }
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      if (profile.profileId === 1) {
        loadLogStorageInto(
          profile.sessionId,
          () => loadBleLogStorage(connected.peripheralId),
          "Bluetooth",
        );
      }
      return "connected" as const;
    } catch (error) {
      connectionAttemptEventsRef.current.cancel(pendingSessionId, connectionGeneration);
      restoreKnownSessionAfterFailedAttempt(
        knownSessionIdsRef.current,
        pendingSessionId,
        wasKnown,
      );
      if (error instanceof BlePairingPinRequiredError) {
        resetConnectionFeedback();
        return "pairing-required" as const;
      }
      const visibleError = presentError(error, "bluetoothConnect");
      reportConnectionError(
        feedbackGeneration,
        error instanceof BleStreamStartError
          ? { key: "connection.streamUnavailable" }
          : visibleError,
      );
      return "failed" as const;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function disconnectSession(sessionId: string) {
    if (disconnectingSessionId) return;
    const session = sessions.find((item) => item.profile.sessionId === sessionId);
    if (!session) return;
    const feedbackGeneration = resetConnectionFeedback();
    setDisconnectingSessionId(sessionId);
    infusionStatusPollerRef.current.remove(sessionId);
    try {
      if (session.profile.transport === "bluetooth") await disconnectBleDevice(session.profile.address);
      else if (session.profile.transport === "serial") await disconnectSerial(session.profile.address);
      else await disconnectWifiDevice(session.profile.address);
      unregisterSession(sessionId);
      setSessions((current) => current.flatMap((item) => {
        if (item.profile.sessionId !== sessionId) return [item];
        return hasLogExportCheckpoint(item.profile)
          ? [{ ...item, connectionState: "disconnected" as const }]
          : [];
      }));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setActivePage("overview");
      }
      void refresh();
    } catch (error) {
      if (knownSessionIdsRef.current.has(sessionId)) {
        infusionStatusPollerRef.current.register(session.profile, Date.now());
      }
      reportConnectionError(
        feedbackGeneration,
        presentError(error, "deviceDisconnect"),
      );
    } finally {
      setDisconnectingSessionId((current) => current === sessionId ? null : current);
    }
  }

  async function forgetTrustedDevice(trustedDeviceId: string) {
    const relatedSessions = sessions.filter(
      (item) => item.profile.trustedDeviceId === trustedDeviceId,
    );
    if (trustedDeviceId.startsWith("wifi:")) {
      for (const session of relatedSessions) {
        await disconnectWifiDevice(session.profile.address);
      }
      const deviceId = trustedDeviceId.slice("wifi:".length);
      await forgetTrustedWifiDevice(deviceId);
      setTrustedWifiDevices((current) =>
        current.filter((device) => device.deviceId !== deviceId),
      );
    } else {
      await forgetTrustedDeviceConnections(trustedDeviceId, relatedSessions, {
        disconnectWifiDevice,
        forgetBleDevice,
      });
    }

    relatedSessions.forEach((session) => unregisterSession(session.profile.sessionId));
    setSessions((current) =>
      current.filter((item) => item.profile.trustedDeviceId !== trustedDeviceId),
    );
    setBluetoothDevices((current) =>
      current.map((device) =>
        device.peripheralId === trustedDeviceId
          ? { ...device, alias: undefined, lastConnected: false, trusted: false }
          : device,
      ),
    );
    setTrustedDevices((current) =>
      current.filter((device) => device.peripheralId !== trustedDeviceId),
    );
    if (relatedSessions.some((item) => item.profile.sessionId === activeSessionId)) {
      setActiveSessionId(null);
    }
  }

  return (
    <div className="app-shell flex min-h-dvh flex-col text-base-content" data-theme={effectiveTheme}>
      <a href="#main-content" className="skip-link btn btn-primary btn-sm">{t("app.skipToMain")}</a>
      <StatusBar sessions={visibleSessions} onNavigate={navigate} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />
      <div className="flex min-h-0 flex-1">
        <DeviceTabRail collapsed={sidebarCollapsed} onOpenSettings={() => setActivePage("settings")} sessions={visibleSessions} activePage={activePage} activeSessionId={activeSessionId} onOpenHome={() => setActivePage("overview")} onSelectSession={openSession} />
        <main id="main-content" tabIndex={-1} className="app-main min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-5">
          {sessionNotice && (
            <div className="alert alert-info mx-auto mb-3 w-full max-w-7xl text-sm font-semibold" role="status">
              {sessionNotice}
            </div>
          )}
          <DesktopSettings active={activePage === "settings"} onOpen={() => setActivePage("settings")} sessions={visibleSessions} themeMode={themeMode} onThemeChange={setThemeMode}
            notificationSettings={notificationSettings} notificationSaveFailed={notificationSaveFailed} onNotificationChange={changeNotificationSetting} />
          {activePage === "overview" && (
            <div className="page-enter mx-auto w-full max-w-7xl">
              <OverviewPage
                onConnectSerial={connectSerialDevice}
                alarmSources={alarmSources}
                sessions={visibleSessions}
                trustedDevices={trustedDevices}
                trustedWifiDevices={trustedWifiDevices}
                reachableWifiDeviceIds={reachableWifiDeviceIds}
                wifiPresenceError={wifiPresenceError}
                connectionKind={selectedKind}
                devices={bluetoothDevices}
                currentWifiNetwork={currentWifiNetwork}
                isWifiNetworkLoading={isWifiNetworkLoading}
                isWifiProvisioning={isWifiProvisioning}
                isRefreshing={isRefreshing}
                isConnecting={isConnecting}
                connectionError={connectionFeedback.message ? resolveLocalizedText(locale, connectionFeedback.message) : ""}
                onConnectionFlowReset={resetConnectionFeedback}
                onKindChange={changeConnectionKind}
                onConnectWifiDevice={connectWifiDevice}
                onConnectWifiOnboarding={connectOnboardedWifi}
                onConnectLanWifi={connectLanWifi}
                onConnectTrustedWifi={connectTrustedWifi}
                onConnectBluetooth={connectBluetooth}
                onRefresh={() => void refresh()}
                onOpenSession={openSession}
                onDisconnect={(sessionId) => void disconnectSession(sessionId)}
                disconnectingSessionId={disconnectingSessionId}
                onForgetTrustedDevice={forgetTrustedDevice}
              />
            </div>
          )}
          {sessions.map((session) => (
            <div
              key={session.profile.sessionId}
              className={activePage === "device" && activeSessionId === session.profile.sessionId
                ? "page-enter mx-auto w-full max-w-7xl"
                : "hidden"}
            >
              <DeviceWorkspace
                session={session}
                onOpenDevices={() => setActivePage("overview")}
                onDisconnect={(sessionId) => void disconnectSession(sessionId)}
                disconnecting={session.profile.sessionId === disconnectingSessionId}
                disconnectError={connectionFeedback.message ? resolveLocalizedText(locale, connectionFeedback.message) : ""}
              />
            </div>
          ))}
        </main>
      </div>
      {activePage !== "overview" && <RealtimeAlarmCenter
        key={activeSessionId ?? "device"}
        sources={alarmSources}
      />}
      <div
        id="global-export-overlays"
        className="pointer-events-none fixed bottom-5 right-5 z-60 flex max-h-[calc(100dvh-2.5rem)] flex-col-reverse items-end gap-2 overflow-y-auto"
        aria-live="polite"
      />
    </div>
  );
}

function profileLogExportDeviceKey(profile: DeviceProfile): string {
  return logExportDeviceKey({
    deviceAlias: profile.alias,
    productNumber: profile.productNumber,
    advertisedName: profile.advertisedName,
    profileId: profile.profileId,
    transport: profile.transport,
    address: profile.address,
    firmware: profile.firmware,
    protocolVersion: profile.protocolVersion,
  });
}

function hasLogExportCheckpoint(profile: DeviceProfile): boolean {
  try {
    return loadLogExportCheckpoint(profileLogExportDeviceKey(profile)) !== null;
  } catch {
    return false;
  }
}
