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
  scanBleDevices,
} from "$lib/ble-client";
import {
  WifiStreamStartError,
  disconnectWifiDevice,
  establishWifiTelemetrySession,
  listenWifiConnectionState,
} from "$lib/wifi-client";
import { isBleConnectionTerminalState, shouldApplyBleScanResult } from "$lib/types";
import type {
  BleConnectionStateEvent,
  BleDevice,
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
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

function formatTargetValue(value: number | null | undefined, unit: string, fractionDigits = 1) {
  if (value === null || value === undefined || Number.isNaN(value)) return undefined;
  return `目标 ${formatMetricValue(value, fractionDigits)} ${unit}`;
}

function modeLabel(mode: BleStatusEvent["mode"]) {
  switch (mode) {
    case "continuousCompression":
      return "持续按压";
    case "continuousVentilation":
      return "持续通气";
    case "15:2":
    case "30:2":
    case "50:2":
      return mode;
    case "ccv":
      return "CCV";
    case "child":
      return "儿童";
    default:
      return "待机";
  }
}

function moduleLabel(module: BleLogEvent["module"]) {
  switch (module) {
    case "press":
      return "按压";
    case "ventilation":
      return "通气";
    case "battery":
      return "电池";
    case "co2":
      return "CO2";
    case "ble":
      return "蓝牙";
    case "system":
      return "系统";
    default:
      return module;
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

const initialDeviceState: DeviceState = {
  connectionState: "disconnected",
  connectionKind: null,
  name: "",
  serial: "",
  model: "TSYD CPR",
  firmware: "--",
  batteryPercent: 0,
  lastSync: "--",
  wifiLabel: "WiFi 未连接",
  bluetoothLabel: "蓝牙未连接",
};

export default function App() {
  const [activePage, setActivePage] = useState<PageKey>("connect");
  const [themeMode, setThemeMode] = useState<ThemeMode>("system");
  const [device, setDevice] = useState<DeviceState>({ ...initialDeviceState });
  const [selectedKind, setSelectedKind] = useState<ConnectionKind>("wifi");
  const [systemPrefersDark, setSystemPrefersDark] = useState(false);
  const [bluetoothDevices, setBluetoothDevices] = useState<BleDevice[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [connectionError, setConnectionError] = useState("");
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
    const mode = modeLabel(bleStatus?.mode ?? "unknown");
    const batteryPercent = bleStatus?.batteryPercent;
    const summary = (() => {
      if (!bleStatus) return "等待蓝牙状态。";
      if (bleStatus.state === "fault") return `故障代码 0x${bleStatus.faultCode.toString(16).toUpperCase().padStart(4, "0")}`;
      if (bleStatus.state === "paused") return "运行已暂停。";
      if (bleStatus.state === "running") {
        return batteryPercent === null ? "运行中。" : `运行中，电量 ${batteryPercent}%。`;
      }
      return batteryPercent === null ? "设备待机。" : `设备待机，电量 ${batteryPercent}%。`;
    })();

    const headline =
      bleStatus?.state === "fault"
        ? "设备故障"
        : bleStatus?.state === "paused"
          ? "运行暂停"
          : bleStatus?.state === "running"
            ? "运行正常"
            : "待机中";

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
          label: "按压深度",
          value: formatMetricValue(latestSample?.depthMm ?? null),
          unit: "mm",
          target: formatTargetValue(latestTargets?.targetDepthMm, "mm"),
          status: metricStatus(latestSample?.depthMm ?? null),
          helper: latestSample?.depthMm === null || latestSample?.depthMm === undefined ? "等待数据" : "实时接收",
        },
        {
          id: "rate",
          label: "按压频率",
          value: formatMetricValue(latestSample?.rateBpm ?? null),
          unit: "bpm",
          target: formatTargetValue(latestTargets?.targetRateBpm, "bpm"),
          status: metricStatus(latestSample?.rateBpm ?? null),
          helper: latestSample?.rateBpm === null || latestSample?.rateBpm === undefined ? "等待数据" : "实时接收",
        },
        {
          id: "tidalVolume",
          label: "潮气量",
          value: formatMetricValue(latestSample?.tidalVolumeMl ?? null, 0),
          unit: "mL",
          target: formatTargetValue(latestTargets?.targetTidalVolumeMl, "mL", 0),
          status: metricStatus(latestSample?.tidalVolumeMl ?? null),
          helper:
            latestSample?.tidalVolumeMl === null || latestSample?.tidalVolumeMl === undefined
              ? "等待数据"
              : "实时接收",
        },
        {
          id: "etco2",
          label: "EtCO₂",
          value: formatMetricValue(latestSample?.etco2Mmhg ?? null),
          unit: "mmHg",
          status: metricStatus(latestSample?.etco2Mmhg ?? null),
          helper:
            latestSample?.etco2Mmhg === null || latestSample?.etco2Mmhg === undefined
              ? "等待数据"
              : "实时接收",
        },
      ],
    };
  }, [bleStatus, latestSample, latestTargets, lastRuntimeSeconds]);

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
              batteryPercent: event.batteryPercent ?? prev.batteryPercent,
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
              const lastPoint = prev[prev.length - 1];
              return [
                ...prev.slice(-59),
                {
                  minute: formatMinute(receivedAt),
                  depth: event.depthMm ?? lastPoint?.depth ?? 0,
                  rate: event.rateBpm ?? lastPoint?.rate ?? 0,
                  tidalVolume: event.tidalVolumeMl ?? lastPoint?.tidalVolume ?? 0,
                  etco2: event.etco2Mmhg ?? lastPoint?.etco2 ?? null,
                  targetDepth: targets?.targetDepthMm ?? lastPoint?.targetDepth ?? null,
                  targetRate: targets?.targetRateBpm ?? lastPoint?.targetRate ?? null,
                  targetTidalVolume: targets?.targetTidalVolumeMl ?? lastPoint?.targetTidalVolume ?? null,
                  anomaly: event.flags === 0 ? undefined : `标志 0x${event.flags.toString(16).toUpperCase()}`,
                },
              ];
            });
            setDevice((prev) => ({
              ...prev,
              lastSync: nowTime(),
            }));
          }),
          listenBleLogEvent((event) => {
            const receivedAt = new Date();
            const module = moduleLabel(event.module);
            const eventCode = `事件 0x${event.code.toString(16).toUpperCase().padStart(4, "0")}`;
            setMachineLogs((prev) => [
              {
                id: `ble-log-${receivedAt.getTime()}-${event.code}-${event.arg0}-${event.arg1}`,
                date: formatDate(receivedAt),
                time: formatTime(receivedAt),
                level: event.level,
                module,
                event: eventCode,
                summary: event.summary,
                rawText: `${formatTime(receivedAt)} ${module} ${event.summary}`,
                integrity: "需复核" as const,
              },
              ...prev,
            ].slice(0, 200));
          }),
          listenBleConnectionState((event) => {
            if (selectedKindRef.current !== "bluetooth") {
              return;
            }
            setDevice((prev) => ({
              ...prev,
              connectionState: mapConnectionState(event.state),
              connectionKind: "bluetooth",
              bluetoothLabel:
                event.message ??
                (event.state === "connected"
                  ? "蓝牙已连接"
                  : event.state === "connecting"
                    ? "蓝牙连接中"
                    : event.state === "error"
                      ? "蓝牙连接失败"
                      : "蓝牙已断开"),
            }));

            if (isBleConnectionTerminalState(event.state)) {
              clearBleTelemetry();
            }

            if (event.state === "error") {
              setConnectionError(event.message ?? "蓝牙连接失败");
              return;
            }

            if (event.state === "connected") {
              setConnectionError("");
            }
          }),
          listenWifiConnectionState((event) => {
            if (selectedKindRef.current !== "wifi") {
              return;
            }
            setDevice((prev) => ({
              ...prev,
              connectionState: mapWifiConnectionState(event.state),
              connectionKind: "wifi",
              serial: event.endpoint ?? prev.serial,
              wifiLabel:
                event.message ??
                (event.state === "connected"
                  ? "WiFi 已连接"
                  : event.state === "connecting"
                    ? "WiFi 连接中"
                    : event.state === "error"
                      ? "WiFi 连接失败"
                      : "WiFi 已断开"),
            }));

            if (isBleConnectionTerminalState(event.state)) {
              clearBleTelemetry();
            }

            if (event.state === "error") {
              setConnectionError(event.message ?? "WiFi 连接失败");
              return;
            }

            if (event.state === "connected") {
              setConnectionError("");
            }
          }),
        ]);

        if (disposed) {
          unlistenStatus();
          unlistenSample();
          unlistenLog();
          unlistenConnectionState();
          unlistenWifiConnectionState();
          return;
        }

        unlisteners.push(
          unlistenStatus,
          unlistenSample,
          unlistenLog,
          unlistenConnectionState,
          unlistenWifiConnectionState,
        );
      } catch (error) {
        console.warn("蓝牙事件监听不可用", error);
      }
    }

    void subscribeBleEvents();

    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  function navigate(page: PageKey) {
    setActivePage(page);
  }

  async function refresh() {
    if (selectedKindRef.current !== "bluetooth") return;

    const requestId = bluetoothScanRequestIdRef.current + 1;
    bluetoothScanRequestIdRef.current = requestId;

    setIsRefreshing(true);
    setConnectionError("");
    setDevice((prev) => ({
      ...prev,
      connectionState: prev.connectionState === "connected" ? prev.connectionState : "discovering",
      connectionKind: "bluetooth",
      bluetoothLabel: "蓝牙扫描中",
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
        bluetoothLabel: devices.length > 0 ? `发现 ${devices.length} 台蓝牙设备` : "未发现蓝牙设备",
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
        bluetoothLabel: "蓝牙扫描失败",
      }));
    } finally {
      if (requestId === bluetoothScanRequestIdRef.current) {
        setIsRefreshing(false);
      }
    }
  }

  function changeConnectionKind(kind: ConnectionKind) {
    setSelectedKind(kind);
    if (kind !== "bluetooth") {
      bluetoothScanRequestIdRef.current += 1;
      setIsRefreshing(false);
    }
    setConnectionError("");
  }

  async function connectWifi(host: string, port: number) {
    setSelectedKind("wifi");
    setConnectionError("");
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
      wifiLabel: "WiFi 连接中",
    }));

    try {
      const connected = await establishWifiTelemetrySession({ host, port });
      setDevice((prev) => ({
        ...prev,
        connectionState: "connected",
        connectionKind: "wifi",
        name: "TSYD CPR",
        serial: connected.endpoint,
        firmware: connected.firmware,
        lastSync: nowTime(),
        wifiLabel: "WiFi 已连接",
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
        wifiLabel: error instanceof WifiStreamStartError ? "实时流不可用" : "WiFi 连接失败",
      }));
    }
  }

  async function connectBluetooth(target: BleDevice, alias: string) {
    setSelectedKind("bluetooth");
    setConnectionError("");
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
      bluetoothLabel: "蓝牙连接中",
    }));

    try {
      const connected = await establishBleTelemetrySession({
        peripheralId: target.peripheralId,
        alias,
        advertisedName: target.advertisedName,
        lastConnectedAt: new Date().toISOString(),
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
        bluetoothLabel: "蓝牙已连接",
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
        bluetoothLabel: error instanceof BleStreamStartError ? "实时流不可用" : "蓝牙连接失败",
      }));
    }
  }

  function changeTheme(nextTheme: ThemeMode) {
    setThemeMode(nextTheme);
  }

  return (
    <div className="flex min-h-dvh flex-col bg-base-200 text-base-content" data-theme={effectiveTheme}>
      <a href="#main-content" className="skip-link btn btn-primary btn-sm">
        跳转到主内容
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
                isRefreshing={isRefreshing}
                connectionError={connectionError}
                onKindChange={changeConnectionKind}
                onConnectWifi={connectWifi}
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
