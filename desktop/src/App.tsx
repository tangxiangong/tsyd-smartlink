import { useEffect, useMemo, useRef, useState } from "react";
import BottomNav from "$lib/components/BottomNav";
import ConnectionPage from "$lib/components/ConnectionPage";
import PreferencesPage from "$lib/components/PreferencesPage";
import RealtimePage from "$lib/components/RealtimePage";
import RecordsPage from "$lib/components/RecordsPage";
import Sidebar from "$lib/components/Sidebar";
import StatusBar from "$lib/components/StatusBar";
import {
  BleStreamStartError,
  disconnectBleDevice,
  establishBleTelemetrySession,
  listenBleConnectionState,
  listenBleLogEvent,
  listenBleStatus,
  listenBleStreamSample,
  listenBleTargets,
  provisionWifiOverBle,
  scanBleDevices,
  scanWifiOverBle,
} from "$lib/ble-client";
import {
  WifiStreamStartError,
  disconnectWifiDevice,
  establishWifiTelemetrySession,
  listenWifiConnectionState,
} from "$lib/wifi-client";
import { resolveLocalizedText, type LocalizedText } from "$lib/i18n";
import { useI18n } from "$lib/i18n-react";
import { buildTelemetryTrendPoint } from "$lib/telemetry";
import { isBleConnectionTerminalState, shouldApplyBleScanResult } from "$lib/types";
import type {
  BleConnectionStateEvent,
  BleDevice,
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  BleWifiNetwork,
  ConnectionKind,
  DeviceState,
  MachineLog,
  PageKey,
  RealtimeMetric,
  RealtimeState,
  ThemeMode,
  TrendPoint,
  WifiConnectionStateEvent,
} from "$lib/types";

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function nowTime() {
  const date = new Date();
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDate(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatTime(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function formatMinute(date: Date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatMetricValue(value: number | null, fractionDigits = 1) {
  if (value === null || Number.isNaN(value)) return "--";
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(fractionDigits).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

function formatTargetValue(
  value: number | null | undefined,
  unit: string,
  t: ReturnType<typeof useI18n>["t"],
  fractionDigits = 1,
) {
  if (value === null || value === undefined || Number.isNaN(value)) return undefined;
  return t("realtime.target", { value: formatMetricValue(value, fractionDigits), unit });
}

function modeLabel(mode: BleStatusEvent["mode"], t: ReturnType<typeof useI18n>["t"]) {
  switch (mode) {
    case "continuousCompression":
      return t("mode.continuousCompression");
    case "continuousVentilation":
      return t("mode.continuousVentilation");
    case "15:2":
    case "30:2":
    case "50:2":
      return mode;
    case "ccv":
      return "CCV";
    case "child":
      return t("mode.child");
    default:
      return t("mode.idle");
  }
}

function metricStatus(value: number | null): RealtimeMetric["status"] {
  return value === null ? "invalid" : "ok";
}

function mapConnectionState(state: BleConnectionStateEvent["state"]): DeviceState["connectionState"] {
  switch (state) {
    case "connecting":
      return "connecting";
    case "connected":
      return "connected";
    case "error":
      return "failed";
    default:
      return "disconnected";
  }
}

function mapWifiConnectionState(state: WifiConnectionStateEvent["state"]): DeviceState["connectionState"] {
  return mapConnectionState(state);
}

function createInitialDeviceState(t: ReturnType<typeof useI18n>["t"]): DeviceState {
  return {
    connectionState: "disconnected",
    connectionKind: null,
    name: "",
    serial: "",
    model: "TSYD CPR",
    firmware: "--",
    batteryPercent: null,
    lastSync: "--",
    wifiLabel: t("connection.wifiDisconnected"),
    bluetoothLabel: t("connection.bluetoothDisconnected"),
  };
}

export default function App() {
  const { locale, t } = useI18n();
  const [activePage, setActivePage] = useState<PageKey>("connect");
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [device, setDevice] = useState<DeviceState>(() => createInitialDeviceState(t));
  const [selectedKind, setSelectedKind] = useState<ConnectionKind>("wifi");
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [bluetoothDevices, setBluetoothDevices] = useState<BleDevice[]>([]);
  const [wifiNetworks, setWifiNetworks] = useState<BleWifiNetwork[]>([]);
  const [isWifiProvisioning, setIsWifiProvisioning] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [connectionError, setConnectionError] = useState<LocalizedText | null>(null);
  const [bleStatus, setBleStatus] = useState<BleStatusEvent | null>(null);
  const [latestSample, setLatestSample] = useState<BleStreamSampleEvent | null>(null);
  const [latestTargets, setLatestTargets] = useState<BleTargetsEvent | null>(null);
  const [lastRuntimeSeconds, setLastRuntimeSeconds] = useState(0);
  const [trendPoints, setTrendPoints] = useState<TrendPoint[]>([]);
  const [machineLogs, setMachineLogs] = useState<MachineLog[]>([]);
  const latestTargetsRef = useRef<BleTargetsEvent | null>(null);
  const bluetoothScanRequestIdRef = useRef(0);
  const selectedKindRef = useRef<ConnectionKind>(selectedKind);

  const effectiveTheme = useMemo(
    () =>
      (themeMode === "system" ? (systemPrefersDark ? "dark" : "light") : themeMode) === "dark"
        ? "cpr-dark"
        : "cpr-light",
    [themeMode, systemPrefersDark],
  );

  const realtime = useMemo<RealtimeState>(() => {
    const runtimeSeconds = bleStatus?.runtimeSeconds ?? 0;
    const running = bleStatus?.state === "running";
    const mode = modeLabel(bleStatus?.mode ?? "unknown", t);
    const batteryPercent = bleStatus?.batteryPercent;
    const summary = (() => {
      if (!bleStatus) return t("realtime.waitingBluetooth");
      if (bleStatus.state === "fault") {
        return t("realtime.faultCode", { code: bleStatus.faultCode.toString(16).toUpperCase().padStart(4, "0") });
      }
      if (bleStatus.state === "paused") return t("realtime.pausedSummary");
      if (bleStatus.state === "running") {
        return batteryPercent == null ? t("realtime.running") : t("realtime.runningBattery", { percent: batteryPercent });
      }
      return batteryPercent == null ? t("realtime.idle") : t("realtime.idleBattery", { percent: batteryPercent });
    })();

    const headline =
      bleStatus?.state === "fault"
        ? t("realtime.headlineFault")
        : bleStatus?.state === "paused"
          ? t("realtime.headlinePaused")
          : bleStatus?.state === "running"
            ? t("realtime.headlineRunning")
            : t("realtime.headlineIdle");

    const headlineStatus: RealtimeState["headlineStatus"] =
      bleStatus?.state === "fault"
        ? "error"
        : bleStatus?.state === "paused"
          ? "warn"
          : bleStatus?.state === "running"
            ? "ok"
            : "idle";

    return {
      running,
      mode,
      runtimeSeconds,
      lastRuntimeSeconds,
      headline,
      headlineStatus,
      summary,
      metrics: [
        {
          id: "depth",
          label: t("realtime.depth"),
          value: formatMetricValue(latestSample?.depthMm ?? null),
          unit: "mm",
          target: formatTargetValue(latestTargets?.targetDepthMm, "mm", t),
          status: metricStatus(latestSample?.depthMm ?? null),
          helper:
            latestSample?.depthMm === null || latestSample?.depthMm === undefined
              ? t("realtime.waitingData")
              : t("realtime.receiving"),
        },
        {
          id: "rate",
          label: t("realtime.rate"),
          value: formatMetricValue(latestSample?.rateBpm ?? null),
          unit: "bpm",
          target: formatTargetValue(latestTargets?.targetRateBpm, "bpm", t),
          status: metricStatus(latestSample?.rateBpm ?? null),
          helper:
            latestSample?.rateBpm === null || latestSample?.rateBpm === undefined
              ? t("realtime.waitingData")
              : t("realtime.receiving"),
        },
        {
          id: "tidalVolume",
          label: t("realtime.tidalVolume"),
          value: formatMetricValue(latestSample?.tidalVolumeMl ?? null, 0),
          unit: "mL",
          target: formatTargetValue(latestTargets?.targetTidalVolumeMl, "mL", t, 0),
          status: metricStatus(latestSample?.tidalVolumeMl ?? null),
          helper:
            latestSample?.tidalVolumeMl === null || latestSample?.tidalVolumeMl === undefined
              ? t("realtime.waitingData")
              : t("realtime.receiving"),
        },
        {
          id: "etco2",
          label: "EtCO₂",
          value: formatMetricValue(latestSample?.etco2Mmhg ?? null),
          unit: "mmHg",
          status: metricStatus(latestSample?.etco2Mmhg ?? null),
          helper:
            latestSample?.etco2Mmhg === null || latestSample?.etco2Mmhg === undefined
              ? t("realtime.waitingData")
              : t("realtime.receiving"),
        },
      ],
    };
  }, [bleStatus, latestSample, latestTargets, lastRuntimeSeconds, t]);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => {
      setSystemPrefersDark(query.matches);
    };

    updateSystemTheme();
    query.addEventListener("change", updateSystemTheme);

    return () => {
      query.removeEventListener("change", updateSystemTheme);
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", effectiveTheme);
  }, [effectiveTheme]);

  useEffect(() => {
    selectedKindRef.current = selectedKind;
  }, [selectedKind]);

  function clearBleTelemetry() {
    setBleStatus(null);
    setLatestSample(null);
    setLatestTargets(null);
    latestTargetsRef.current = null;
    setLastRuntimeSeconds(0);
    setTrendPoints([]);
  }

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    async function subscribeBleEvents() {
      try {
        const [
          unlistenStatus,
          unlistenTargets,
          unlistenSample,
          unlistenLog,
          unlistenConnectionState,
          unlistenWifiConnectionState,
        ] = await Promise.all([
          listenBleStatus((event) => {
            setBleStatus(event);
            if (event.runtimeSeconds > 0 || event.state !== "idle") {
              setLastRuntimeSeconds(event.runtimeSeconds);
            }
            setDevice((prev) => ({
              ...prev,
              batteryPercent: event.batteryPercent,
              lastSync: nowTime(),
            }));
          }),
          listenBleTargets((event) => {
            latestTargetsRef.current = event;
            setLatestTargets(event);
          }),
          listenBleStreamSample((event) => {
            const receivedAt = new Date();
            const targets = latestTargetsRef.current;
            setLatestSample(event);
            setTrendPoints((prev) => {
              return [
                ...prev.slice(-59),
                buildTelemetryTrendPoint({
                  minute: formatMinute(receivedAt),
                  sample: event,
                  targets,
                  previous: prev[prev.length - 1],
                }),
              ];
            });
            setDevice((prev) => ({
              ...prev,
              lastSync: nowTime(),
            }));
          }),
          listenBleLogEvent((event) => {
            const receivedAt = new Date();
            setMachineLogs((prev) => [
              {
                id: `ble-log-${receivedAt.getTime()}-${event.code}-${event.arg0}-${event.arg1}`,
                date: formatDate(receivedAt),
                time: formatTime(receivedAt),
                level: event.level,
                module: event.module,
                event: event.eventName,
                summary: event.summary,
                rawText: `${formatTime(receivedAt)} ${event.module} ${event.eventName} ${event.summary} code=0x${event.code.toString(16).toUpperCase().padStart(4, "0")}`,
                integrity: "需复核" as const,
              },
              ...prev,
            ].slice(0, 200));
          }),
          listenBleConnectionState((event) => {
            if (selectedKindRef.current !== "bluetooth") {
              return;
            }
            const terminal = isBleConnectionTerminalState(event.state);
            setDevice((prev) => ({
              ...prev,
              connectionState: mapConnectionState(event.state),
              connectionKind: "bluetooth",
              batteryPercent: terminal ? null : prev.batteryPercent,
              bluetoothLabel:
                event.message ??
                (event.state === "connected"
                  ? t("connection.bluetoothConnected")
                  : event.state === "connecting"
                    ? t("connection.bluetoothConnecting")
                    : event.state === "error"
                      ? t("connection.bluetoothFailed")
                      : t("connection.bluetoothDisconnected")),
            }));

            if (terminal) {
              clearBleTelemetry();
            }

            if (event.state === "error") {
              setConnectionError(event.message ?? { key: "connection.bluetoothFailed" });
              return;
            }

            if (event.state === "connected") {
              setConnectionError(null);
            }
          }),
          listenWifiConnectionState((event) => {
            if (selectedKindRef.current !== "wifi") {
              return;
            }
            const terminal = isBleConnectionTerminalState(event.state);
            setDevice((prev) => ({
              ...prev,
              connectionState: mapWifiConnectionState(event.state),
              connectionKind: "wifi",
              serial: event.endpoint ?? prev.serial,
              batteryPercent: terminal ? null : prev.batteryPercent,
              wifiLabel:
                event.message ??
                (event.state === "connected"
                  ? t("connection.wifiConnected")
                  : event.state === "connecting"
                    ? t("connection.wifiConnecting")
                    : event.state === "error"
                      ? t("connection.wifiFailed")
                      : t("connection.wifiDisconnectedShort")),
            }));

            if (terminal) {
              clearBleTelemetry();
            }

            if (event.state === "error") {
              setConnectionError(event.message ?? { key: "connection.wifiFailed" });
              return;
            }

            if (event.state === "connected") {
              setConnectionError(null);
            }
          }),
        ]);

        if (disposed) {
          unlistenStatus();
          unlistenTargets();
          unlistenSample();
          unlistenLog();
          unlistenConnectionState();
          unlistenWifiConnectionState();
          return;
        }

        unlisteners.push(
          unlistenStatus,
          unlistenTargets,
          unlistenSample,
          unlistenLog,
          unlistenConnectionState,
          unlistenWifiConnectionState,
        );
      } catch (error) {
        console.warn("Telemetry event listeners unavailable", error);
      }
    }

    void subscribeBleEvents();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [t]);

  function navigate(page: PageKey) {
    setActivePage(page);
  }

  async function refresh() {
    if (selectedKindRef.current === "wifi") {
      if (device.connectionKind !== "bluetooth" || device.connectionState !== "connected") {
        setConnectionError("请先通过蓝牙连接并完成设备配对");
        return;
      }
      setIsRefreshing(true);
      setConnectionError("");
      try {
        const networks = await scanWifiOverBle();
        setWifiNetworks(networks);
        if (networks.length === 0) {
          setConnectionError("设备未扫描到可用 WiFi 网络");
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
    setDevice((prev) => ({
      ...prev,
      connectionState: prev.connectionState === "connected" ? prev.connectionState : "discovering",
      connectionKind: "bluetooth",
      bluetoothLabel: t("connection.bluetoothScanning"),
    }));

    try {
      const devices = await scanBleDevices();
      if (!shouldApplyBleScanResult(selectedKindRef.current, requestId, bluetoothScanRequestIdRef.current)) {
        return;
      }
      setBluetoothDevices(devices);
      setDevice((prev) => ({
        ...prev,
        connectionState: prev.connectionState === "connected" ? prev.connectionState : "disconnected",
        connectionKind: "bluetooth",
        bluetoothLabel:
          devices.length > 0 ? t("connection.bluetoothFound", { count: devices.length }) : t("connection.bluetoothNone"),
      }));
    } catch (error) {
      if (!shouldApplyBleScanResult(selectedKindRef.current, requestId, bluetoothScanRequestIdRef.current)) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setConnectionError(message);
      setDevice((prev) => ({
        ...prev,
        connectionState: prev.connectionState === "connected" ? prev.connectionState : "failed",
        connectionKind: "bluetooth",
        bluetoothLabel: t("connection.bluetoothScanFailed"),
      }));
    } finally {
      if (requestId === bluetoothScanRequestIdRef.current) {
        setIsRefreshing(false);
      }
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
    setSelectedKind("wifi");
    setConnectionError(null);
    clearBleTelemetry();
    setMachineLogs([]);
    try {
      await disconnectBleDevice();
    } catch {
      // The desktop app presents one active telemetry transport at a time.
    }
    setDevice((prev) => ({
      ...prev,
      connectionState: "connecting",
      connectionKind: "wifi",
      name: "TSYD CPR",
      serial: `${host}:${port}`,
      batteryPercent: null,
      wifiLabel: t("connection.wifiConnecting"),
    }));

    try {
      let connected: Awaited<ReturnType<typeof establishWifiTelemetrySession>> | undefined;
      let lastError: unknown;
      const attempts = retryUntilReady ? 8 : 1;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          connected = await establishWifiTelemetrySession({ host, port });
          break;
        } catch (error) {
          lastError = error;
          if (attempt + 1 < attempts) {
            await new Promise((resolve) => window.setTimeout(resolve, 750));
          }
        }
      }
      if (!connected) throw lastError ?? new Error("WiFi 连接失败");
      setDevice((prev) => ({
        ...prev,
        connectionState: "connected",
        connectionKind: "wifi",
        name: "TSYD CPR",
        serial: connected.endpoint,
        firmware: connected.firmware,
        lastSync: nowTime(),
        wifiLabel: t("connection.wifiConnected"),
      }));
      setActivePage("realtime");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      clearBleTelemetry();
      setConnectionError(message);
      setDevice((prev) => ({
        ...prev,
        connectionState: "failed",
        connectionKind: "wifi",
        wifiLabel: error instanceof WifiStreamStartError ? t("connection.streamUnavailable") : t("connection.wifiFailed"),
      }));
    }
  }

  async function provisionWifi(ssid: string, password: string) {
    setIsWifiProvisioning(true);
    setConnectionError("");
    try {
      const endpoint = await provisionWifiOverBle(ssid, password);
      await connectWifi(endpoint.host, endpoint.port, true);
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsWifiProvisioning(false);
    }
  }

  async function connectBluetooth(target: BleDevice, alias: string, pairingPin: string) {
    setSelectedKind("bluetooth");
    setConnectionError(null);
    clearBleTelemetry();
    setMachineLogs([]);
    try {
      await disconnectWifiDevice();
    } catch {
      // The desktop app presents one active telemetry transport at a time.
    }
    setDevice((prev) => ({
      ...prev,
      connectionState: "connecting",
      connectionKind: "bluetooth",
      name: alias,
      serial: "",
      batteryPercent: null,
      bluetoothLabel: t("connection.bluetoothConnecting"),
    }));

    try {
      const connected = await establishBleTelemetrySession({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt: new Date().toISOString(),
        pairingPin,
      });

      setBluetoothDevices((prev) =>
        prev.map((device) =>
          device.peripheralId === connected.peripheralId
            ? {
                ...device,
                alias: connected.alias,
                lastConnected: true,
                trusted: true,
              }
            : {
                ...device,
                lastConnected: false,
              },
        ),
      );
      setDevice((prev) => ({
        ...prev,
        connectionState: "connected",
        connectionKind: "bluetooth",
        name: connected.alias,
        serial: "",
        firmware: connected.firmware,
        lastSync: nowTime(),
        bluetoothLabel: t("connection.bluetoothConnected"),
      }));
      setActivePage("realtime");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      clearBleTelemetry();
      setConnectionError(message);
      setDevice((prev) => ({
        ...prev,
        connectionState: "failed",
        connectionKind: "bluetooth",
        bluetoothLabel: error instanceof BleStreamStartError ? t("connection.streamUnavailable") : t("connection.bluetoothFailed"),
      }));
    }
  }

  function changeTheme(nextTheme: ThemeMode) {
    setThemeMode(nextTheme);
  }

  return (
    <div className="flex min-h-dvh flex-col bg-base-200 text-base-content" data-theme={effectiveTheme}>
      <a href="#main-content" className="skip-link btn btn-primary btn-sm">
        {t("app.skipToMain")}
      </a>

      <StatusBar device={device} />

      <div className="flex min-h-0 flex-1">
        <Sidebar active={activePage} onNavigate={navigate} />

        <main
          id="main-content"
          className="min-w-0 flex-1 overflow-y-auto px-3 pb-24 pt-3 sm:px-5 sm:pt-5 lg:pb-6"
          aria-live="polite"
        >
          <div key={activePage} className="page-enter mx-auto w-full max-w-6xl">
            {activePage === "connect" ? (
              <ConnectionPage
                connectionKind={selectedKind}
                devices={bluetoothDevices}
                wifiNetworks={wifiNetworks}
                wifiProvisionAvailable={device.connectionKind === "bluetooth" && device.connectionState === "connected"}
                isWifiProvisioning={isWifiProvisioning}
                isRefreshing={isRefreshing}
                connectionError={connectionError ? resolveLocalizedText(locale, connectionError) : ""}
                onKindChange={changeConnectionKind}
                onConnectWifi={connectWifi}
                onProvisionWifi={provisionWifi}
                onConnectBluetooth={connectBluetooth}
                onRefresh={() => {
                  void refresh();
                }}
              />
            ) : activePage === "realtime" ? (
              <RealtimePage realtime={realtime} points={trendPoints} recentLogs={machineLogs} />
            ) : activePage === "records" ? (
              <RecordsPage logs={machineLogs} />
            ) : activePage === "preferences" ? (
              <PreferencesPage device={device} themeMode={themeMode} onThemeChange={changeTheme} />
            ) : null}
          </div>
        </main>
      </div>

      <BottomNav active={activePage} onNavigate={navigate} />
    </div>
  );
}
