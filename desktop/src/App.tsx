import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import DeviceWorkspace from "$lib/components/DeviceWorkspace";
import DeviceTabRail from "$lib/components/DeviceTabRail";
import OverviewPage from "$lib/components/OverviewPage";
import StatusBar from "$lib/components/StatusBar";
import {
  BlePairingPinRequiredError,
  BleStreamStartError,
  connectBleDevice,
  disconnectBleDevice,
  establishBleTelemetrySession,
  forgetBleDevice,
  getCurrentWifiNetwork,
  listenBleConnectionState,
  listenBleLogEvent,
  listenBleStatus,
  listenBleStreamSample,
  listenBleTargets,
  loadTrustedBleDevices,
  loadBleHistory,
  provisionCurrentWifiOverBle,
  scanBleDevices,
} from "$lib/ble-client";
import {
  initialConnectionFeedback,
  reduceConnectionFeedback,
} from "$lib/connection-feedback";
import { WifiStreamStartError, disconnectWifiDevice, establishWifiTelemetrySession, listenWifiConnectionState, loadWifiHistory } from "$lib/wifi-client";
import { createDeviceSession, deviceRegistry, reduceDeviceSession, type DeviceEvent, type DeviceProfile, type DeviceSession } from "$lib/device-kernel";
import { forgetTrustedDeviceConnections } from "$lib/forget-device";
import { historicalLogToMachineLog } from "$lib/historical-logs";
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import type { BleDevice, ConnectionKind, CurrentWifiNetwork, PageKey, ThemeMode, TrustedBleDevice } from "$lib/types";

function upsertSession(sessions: DeviceSession[], session: DeviceSession) {
  const index = sessions.findIndex((item) => item.profile.sessionId === session.profile.sessionId);
  if (index < 0) return [...sessions, session];
  return sessions.map((item, itemIndex) => itemIndex === index ? session : item);
}

export default function App() {
  const { locale, t } = useI18n();
  const [activePage, setActivePage] = useState<PageKey>("overview");
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [selectedKind, setSelectedKind] = useState<ConnectionKind>("bluetooth");
  const [bluetoothDevices, setBluetoothDevices] = useState<BleDevice[]>([]);
  const [trustedDevices, setTrustedDevices] = useState<TrustedBleDevice[]>([]);
  const [currentWifiNetwork, setCurrentWifiNetwork] = useState<CurrentWifiNetwork | null>(null);
  const [isWifiNetworkLoading, setIsWifiNetworkLoading] = useState(false);
  const [isWifiProvisioning, setIsWifiProvisioning] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [disconnectingSessionId, setDisconnectingSessionId] = useState<string | null>(null);
  const [connectionFeedback, dispatchConnectionFeedback] = useReducer(
    reduceConnectionFeedback,
    initialConnectionFeedback,
  );
  const connectionFeedbackGenerationRef = useRef(0);
  const bluetoothScanRequestIdRef = useRef(0);
  const connectingRef = useRef(false);
  const selectedKindRef = useRef<ConnectionKind>(selectedKind);

  const effectiveTheme = useMemo(
    () => (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark" ? "cpr-dark" : "cpr-light",
    [themeMode, systemPrefersDark],
  );
  const activeSession = sessions.find((session) => session.profile.sessionId === activeSessionId) ?? null;

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemPrefersDark(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", effectiveTheme);
  }, [effectiveTheme]);

  useEffect(() => {
    selectedKindRef.current = selectedKind;
  }, [selectedKind]);

  useEffect(() => {
    if (selectedKind === "wifi") void refreshCurrentWifiNetwork();
  }, [selectedKind]);

  useEffect(() => {
    void refresh();
  }, []);

  function dispatch(sessionId: string, event: DeviceEvent) {
    setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? reduceDeviceSession(session, event, deviceRegistry) : session));
  }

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

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    async function subscribe() {
      try {
        const listeners = await Promise.all([
          listenBleStatus((payload) => dispatch(payload.sessionId, { type: "status", payload, receivedAt: new Date() })),
          listenBleTargets((payload) => dispatch(payload.sessionId, { type: "targets", payload, receivedAt: new Date() })),
          listenBleStreamSample((payload) => dispatch(payload.sessionId, { type: "sample", payload, receivedAt: new Date() })),
          listenBleLogEvent((payload) => dispatch(payload.sessionId, { type: "log", payload, receivedAt: new Date() })),
          listenBleConnectionState((event) => {
            if (!event.peripheralId) return;
            const sessionId = `ble:${event.peripheralId}`;
            setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? { ...session, connectionState: event.state === "error" ? "failed" : event.state } : session));
            if (event.state === "error") {
              dispatchConnectionFeedback({
                type: "report",
                generation: connectionFeedbackGenerationRef.current,
                source: "session",
                message: event.message ?? { key: "connection.bluetoothFailed" },
              });
            }
          }),
          listenWifiConnectionState((event) => {
            if (!event.endpoint) return;
            const sessionId = `wifi:${event.endpoint}`;
            setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? { ...session, connectionState: event.state === "error" ? "failed" : event.state } : session));
            if (event.state === "error") {
              dispatchConnectionFeedback({
                type: "report",
                generation: connectionFeedbackGenerationRef.current,
                source: "session",
                message: event.message ?? { key: "connection.wifiFailed" },
              });
            }
          }),
        ]);
        if (disposed) listeners.forEach((unlisten) => unlisten());
        else unlisteners.push(...listeners);
      } catch (error) {
        console.warn("Device event listeners unavailable", error);
      }
    }
    void subscribe();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  function navigate(page: PageKey) {
    setActivePage(page);
  }

  function openSession(sessionId: string) {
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
      const [devices] = await Promise.all([
        scanBleDevices(),
        trustedDevicesRequest,
        selectedKindRef.current === "wifi"
          ? refreshCurrentWifiNetwork(feedbackGeneration)
          : Promise.resolve(),
      ]);
      if (requestId === bluetoothScanRequestIdRef.current) setBluetoothDevices(devices);
    } catch (error) {
      if (requestId === bluetoothScanRequestIdRef.current) {
        reportConnectionError(
          feedbackGeneration,
          error instanceof Error ? error.message : String(error),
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
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setIsWifiNetworkLoading(false);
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
  ) {
    if (connectingRef.current) return false;
    const feedbackGeneration = resetConnectionFeedback();
    connectingRef.current = true;
    setIsConnecting(true);
    try {
      let bootstrap: Awaited<ReturnType<typeof establishWifiTelemetrySession>> | undefined;
      let lastError: unknown;
      const attempts = retryUntilReady ? 8 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          bootstrap = await establishWifiTelemetrySession({ host, port });
          break;
        } catch (error) {
          lastError = error;
          if (attempt + 1 < attempts) {
            await new Promise((resolve) => window.setTimeout(resolve, 750));
          }
        }
      }
      if (!bootstrap) throw lastError ?? new Error("无法连接 WiFi 设备");
      const { connected, status } = bootstrap;
      const profile: DeviceProfile = {
        sessionId: `wifi:${connected.endpoint}`,
        transport: "wifi",
        address: connected.endpoint,
        trustedDeviceId: trustedDevice?.peripheralId ?? null,
        alias: trustedDevice?.alias ?? trustedDevice?.advertisedName ?? connected.endpoint,
        advertisedName: trustedDevice?.advertisedName ?? "",
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = reduceDeviceSession(
        createDeviceSession(profile, deviceRegistry),
        { type: "status", payload: status, receivedAt: new Date() },
        deviceRegistry,
      );
      setSessions((current) => upsertSession(current, session));
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      void loadWifiHistory(connected.endpoint)
        .then((records) => dispatch(profile.sessionId, {
          type: "history",
          payload: records.map(historicalLogToMachineLog),
          receivedAt: new Date(),
        }))
        .catch((error) => console.warn("Unable to load WiFi device history", error));
      return true;
    } catch (error) {
      reportConnectionError(
        feedbackGeneration,
        error instanceof WifiStreamStartError
          ? { key: "connection.streamUnavailable" }
          : error instanceof Error
            ? error.message
            : String(error),
      );
      return false;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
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
    setIsWifiProvisioning(true);
    let connectedPeripheralId: string | null = null;
    let endpoint: Awaited<ReturnType<typeof provisionCurrentWifiOverBle>> | null = null;
    try {
      const lastConnectedAt = new Date().toISOString();
      const connected = await connectBleDevice({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt,
        pairingPin,
      });
      connectedPeripheralId = connected.peripheralId;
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
      endpoint = await provisionCurrentWifiOverBle(connected.peripheralId);
      try {
        await disconnectBleDevice(connected.peripheralId);
      } catch {
        // The device may close BLE itself while switching to WiFi.
      }
      connectedPeripheralId = null;
      setBluetoothDevices((current) =>
        current.map((device) =>
          device.peripheralId === connected.peripheralId
            ? { ...device, alias: connected.alias, lastConnected: true, trusted: true }
            : device,
        ),
      );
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
        error instanceof Error ? error.message : String(error),
      );
      return "failed" as const;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
      setIsWifiProvisioning(false);
    }

    if (!endpoint) return "failed" as const;
    const connected = await connectWifi(endpoint.host, endpoint.port, true, {
      peripheralId: target.peripheralId,
      advertisedName: target.advertisedName,
      alias,
    });
    return connected ? "connected" as const : "failed" as const;
  }

  async function connectBluetooth(target: BleDevice, alias: string, pairingPin?: string) {
    if (connectingRef.current) return "failed" as const;
    const feedbackGeneration = resetConnectionFeedback();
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
      });
      const profile: DeviceProfile = {
        sessionId: `ble:${connected.peripheralId}`,
        transport: "bluetooth",
        address: connected.peripheralId,
        trustedDeviceId: connected.peripheralId,
        alias: connected.alias,
        advertisedName: connected.advertisedName,
        protocolVersion: connected.protocolVersion,
        profileId: connected.profileId,
        firmware: connected.firmware,
        productNumber: connected.productNumber,
      };
      const session = reduceDeviceSession(
        createDeviceSession(profile, deviceRegistry),
        { type: "status", payload: status, receivedAt: new Date() },
        deviceRegistry,
      );
      setSessions((current) => upsertSession(current, session));
      setBluetoothDevices((current) => current.map((device) => device.peripheralId === connected.peripheralId ? { ...device, alias: connected.alias, lastConnected: true, trusted: true } : device));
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
      setActiveSessionId(profile.sessionId);
      setActivePage("device");
      void loadBleHistory(connected.peripheralId)
        .then((records) => dispatch(profile.sessionId, {
          type: "history",
          payload: records.map(historicalLogToMachineLog),
          receivedAt: new Date(),
        }))
        .catch((error) => console.warn("Unable to load Bluetooth device history", error));
      return "connected" as const;
    } catch (error) {
      if (error instanceof BlePairingPinRequiredError) {
        resetConnectionFeedback();
        return "pairing-required" as const;
      }
      reportConnectionError(
        feedbackGeneration,
        error instanceof BleStreamStartError
          ? { key: "connection.streamUnavailable" }
          : error instanceof Error
            ? error.message
            : String(error),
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
    try {
      if (session.profile.transport === "bluetooth") await disconnectBleDevice(session.profile.address);
      else await disconnectWifiDevice(session.profile.address);
      setSessions((current) => current.filter((item) => item.profile.sessionId !== sessionId));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setActivePage("overview");
      }
      void refresh();
    } catch (error) {
      reportConnectionError(feedbackGeneration, {
        key: "device.disconnectFailed",
        values: {
          message: error instanceof Error ? error.message : String(error),
        },
      });
    } finally {
      setDisconnectingSessionId((current) => current === sessionId ? null : current);
    }
  }

  async function forgetTrustedDevice(trustedDeviceId: string) {
    const relatedSessions = sessions.filter(
      (item) => item.profile.trustedDeviceId === trustedDeviceId,
    );
    await forgetTrustedDeviceConnections(trustedDeviceId, relatedSessions, {
      disconnectWifiDevice,
      forgetBleDevice,
    });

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
    <div className="flex min-h-dvh flex-col bg-base-200 text-base-content" data-theme={effectiveTheme}>
      <a href="#main-content" className="skip-link btn btn-primary btn-sm">{t("app.skipToMain")}</a>
      <StatusBar sessions={sessions} themeMode={themeMode} onThemeChange={setThemeMode} onNavigate={navigate} />
      <div className="flex min-h-0 flex-1">
        {sessions.length > 0 && (
          <DeviceTabRail sessions={sessions} activePage={activePage} activeSessionId={activeSessionId} onOpenHome={() => setActivePage("overview")} onSelectSession={openSession} />
        )}
        <main id="main-content" className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-5" aria-live="polite">
          <div key={`${activePage}-${activeSessionId ?? "none"}`} className="page-enter mx-auto w-full max-w-7xl">
            {activePage === "overview" ? (
              <OverviewPage
                sessions={sessions}
                trustedDevices={trustedDevices}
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
                onConnectBluetooth={connectBluetooth}
                onRefresh={() => void refresh()}
                onOpenSession={openSession}
                onDisconnect={(sessionId) => void disconnectSession(sessionId)}
                disconnectingSessionId={disconnectingSessionId}
                onForgetTrustedDevice={forgetTrustedDevice}
              />
            ) : (
              <DeviceWorkspace
                session={activeSession}
                onOpenDevices={() => setActivePage("overview")}
                onDisconnect={(sessionId) => void disconnectSession(sessionId)}
                disconnecting={activeSessionId === disconnectingSessionId}
                disconnectError={connectionFeedback.message ? resolveLocalizedText(locale, connectionFeedback.message) : ""}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
