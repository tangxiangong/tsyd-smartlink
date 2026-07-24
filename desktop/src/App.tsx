import { useEffect, useMemo, useRef, useState } from "react";
import DeviceWorkspace from "$lib/components/DeviceWorkspace";
import DeviceTabRail from "$lib/components/DeviceTabRail";
import OverviewPage from "$lib/components/OverviewPage";
import StatusBar from "$lib/components/StatusBar";
import {
  BlePairingPinRequiredError,
  BleStreamStartError,
  disconnectBleDevice,
  establishBleTelemetrySession,
  listenBleConnectionState,
  listenBleLogEvent,
  listenBleStatus,
  listenBleStreamSample,
  listenBleTargets,
  loadBleHistory,
  provisionWifiOverBle,
  scanBleDevices,
  scanWifiOverBle,
} from "$lib/ble-client";
import { WifiStreamStartError, disconnectWifiDevice, establishWifiTelemetrySession, listenWifiConnectionState, loadWifiHistory } from "$lib/wifi-client";
import { createDeviceSession, deviceRegistry, reduceDeviceSession, type DeviceEvent, type DeviceProfile, type DeviceSession } from "$lib/device-kernel";
import { historicalLogToMachineLog } from "$lib/historical-logs";
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import { shouldApplyBleScanResult } from "$lib/types";
import type { BleDevice, BleWifiNetwork, ConnectionKind, PageKey, ThemeMode } from "$lib/types";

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
  const [wifiNetworks, setWifiNetworks] = useState<BleWifiNetwork[]>([]);
  const [isWifiProvisioning, setIsWifiProvisioning] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connectionError, setConnectionError] = useState<LocalizedText | null>(null);
  const bluetoothScanRequestIdRef = useRef(0);
  const connectingRef = useRef(false);
  const selectedKindRef = useRef<ConnectionKind>(selectedKind);

  const effectiveTheme = useMemo(
    () => (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark" ? "cpr-dark" : "cpr-light",
    [themeMode, systemPrefersDark],
  );
  const activeSession = sessions.find((session) => session.profile.sessionId === activeSessionId) ?? null;
  const provisioningBleSession =
    sessions.find(
      (session) =>
        session.profile.sessionId === activeSessionId &&
        session.profile.transport === "bluetooth" &&
        session.connectionState === "connected",
    ) ??
    sessions.find(
      (session) => session.profile.transport === "bluetooth" && session.connectionState === "connected",
    ) ??
    null;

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

  function dispatch(sessionId: string, event: DeviceEvent) {
    setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? reduceDeviceSession(session, event, deviceRegistry) : session));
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
            if (event.state === "error") setConnectionError(event.message ?? { key: "connection.bluetoothFailed" });
          }),
          listenWifiConnectionState((event) => {
            if (!event.endpoint) return;
            const sessionId = `wifi:${event.endpoint}`;
            setSessions((current) => current.map((session) => session.profile.sessionId === sessionId ? { ...session, connectionState: event.state === "error" ? "failed" : event.state } : session));
            if (event.state === "error") setConnectionError(event.message ?? { key: "connection.wifiFailed" });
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
    if (selectedKindRef.current === "wifi") {
      if (!provisioningBleSession) {
        setConnectionError({ key: "connection.wifiProvisionRequiresBluetooth" });
        return;
      }
      setIsRefreshing(true);
      setConnectionError(null);
      try {
        const networks = await scanWifiOverBle(provisioningBleSession.profile.address);
        setWifiNetworks(networks);
        if (networks.length === 0) {
          setConnectionError({ key: "connection.wifiNone" });
        }
      } catch (error) {
        setConnectionError(error instanceof Error ? error.message : String(error));
      } finally {
        setIsRefreshing(false);
      }
      return;
    }

    const requestId = bluetoothScanRequestIdRef.current + 1;
    bluetoothScanRequestIdRef.current = requestId;
    setIsRefreshing(true);
    setConnectionError(null);
    try {
      const devices = await scanBleDevices();
      if (shouldApplyBleScanResult(selectedKindRef.current, requestId, bluetoothScanRequestIdRef.current)) setBluetoothDevices(devices);
    } catch (error) {
      if (shouldApplyBleScanResult(selectedKindRef.current, requestId, bluetoothScanRequestIdRef.current)) setConnectionError(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestId === bluetoothScanRequestIdRef.current) setIsRefreshing(false);
    }
  }

  function changeConnectionKind(kind: ConnectionKind) {
    selectedKindRef.current = kind;
    setSelectedKind(kind);
    if (kind !== "bluetooth") {
      bluetoothScanRequestIdRef.current += 1;
      setIsRefreshing(false);
    }
    setConnectionError(null);
  }

  async function connectWifi(host: string, port: number, retryUntilReady = false) {
    if (connectingRef.current) return false;
    connectingRef.current = true;
    setIsConnecting(true);
    setConnectionError(null);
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
        alias: connected.endpoint,
        advertisedName: "",
        protocolVersion: connected.protocolVersion,
        profileId: connected.modelId,
        firmware: connected.firmware,
        productNumber: null,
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
      setConnectionError(error instanceof WifiStreamStartError ? { key: "connection.streamUnavailable" } : error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function provisionWifi(ssid: string, password: string) {
    if (!provisioningBleSession) {
      setConnectionError({ key: "connection.wifiProvisionRequiresBluetooth" });
      return;
    }
    const bleSessionId = provisioningBleSession.profile.sessionId;
    const peripheralId = provisioningBleSession.profile.address;
    setIsWifiProvisioning(true);
    setConnectionError(null);
    try {
      const endpoint = await provisionWifiOverBle(peripheralId, ssid, password);
      try {
        await disconnectBleDevice(peripheralId);
      } catch {
        // The device may close BLE itself while switching to WiFi.
      }
      setSessions((current) => current.filter((session) => session.profile.sessionId !== bleSessionId));
      if (activeSessionId === bleSessionId) setActiveSessionId(null);
      await connectWifi(endpoint.host, endpoint.port, true);
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsWifiProvisioning(false);
    }
  }

  async function connectBluetooth(target: BleDevice, alias: string, pairingPin?: string) {
    if (connectingRef.current) return "failed" as const;
    connectingRef.current = true;
    setIsConnecting(true);
    setConnectionError(null);
    try {
      const { connected, status } = await establishBleTelemetrySession({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt: new Date().toISOString(),
        pairingPin,
      });
      const profile: DeviceProfile = {
        sessionId: `ble:${connected.peripheralId}`,
        transport: "bluetooth",
        address: connected.peripheralId,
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
        setConnectionError(null);
        return "pairing-required" as const;
      }
      setConnectionError(error instanceof BleStreamStartError ? { key: "connection.streamUnavailable" } : error instanceof Error ? error.message : String(error));
      return "failed" as const;
    } finally {
      connectingRef.current = false;
      setIsConnecting(false);
    }
  }

  async function disconnectSession(sessionId: string) {
    const session = sessions.find((item) => item.profile.sessionId === sessionId);
    if (!session) return;
    try {
      if (session.profile.transport === "bluetooth") await disconnectBleDevice(session.profile.address);
      else await disconnectWifiDevice(session.profile.address);
      setSessions((current) => current.filter((item) => item.profile.sessionId !== sessionId));
      if (activeSessionId === sessionId) setActiveSessionId(null);
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : String(error));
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
                connectionKind={selectedKind}
                devices={bluetoothDevices}
                wifiNetworks={wifiNetworks}
                wifiProvisionAvailable={provisioningBleSession !== null}
                isWifiProvisioning={isWifiProvisioning}
                isRefreshing={isRefreshing}
                isConnecting={isConnecting}
                connectionError={connectionError ? resolveLocalizedText(locale, connectionError) : ""}
                onKindChange={changeConnectionKind}
                onConnectWifi={connectWifi}
                onProvisionWifi={provisionWifi}
                onConnectBluetooth={connectBluetooth}
                onRefresh={() => void refresh()}
                onOpenSession={openSession}
                onDisconnect={(sessionId) => void disconnectSession(sessionId)}
              />
            ) : (
              <DeviceWorkspace session={activeSession} onOpenDevices={() => setActivePage("overview")} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
