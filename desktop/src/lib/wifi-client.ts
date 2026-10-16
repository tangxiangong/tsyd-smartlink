import { diagnosticInvoke } from "./runtime-log";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BatteryDetails,
  UsageTimeDetails,
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  HistoricalLogRecord,
  HistoryCursor,
  HistoryFilters,
  HistoryPage,
  LogStorageInfo,
  LanWifiDevice,
  TrustedWifiDevice,
  WifiConnectedDevice,
  WifiConnectionStateEvent,
} from "./types";

export type WifiConnectInput = {
  host: string;
  port: number;
  pairingPin?: string;
  profileId?: number;
};

const pairingPinRequiredPrefix = "PAIRING_PIN_REQUIRED:";

export class WifiPairingPinRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WifiPairingPinRequiredError";
  }
}

function mapWifiPairingError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith(pairingPinRequiredPrefix)
    ? new WifiPairingPinRequiredError(message.slice(pairingPinRequiredPrefix.length))
    : error instanceof Error
      ? error
      : new Error(message);
}

export async function connectWifiDevice(input: WifiConnectInput): Promise<WifiConnectedDevice> {
  try {
    return await diagnosticInvoke<WifiConnectedDevice>("wifi_connect", { request: input });
  } catch (error) {
    throw mapWifiPairingError(error);
  }
}

export async function connectTrustedWifiDevice(deviceId: string): Promise<WifiConnectedDevice> {
  try {
    return await diagnosticInvoke<WifiConnectedDevice>("wifi_connect_trusted", {
      request: { deviceId },
    });
  } catch (error) {
    throw mapWifiPairingError(error);
  }
}

export function scanLanWifiDevices(): Promise<LanWifiDevice[]> {
  return diagnosticInvoke<LanWifiDevice[]>("wifi_scan_lan");
}

/** Device ids of the trusted WiFi devices reachable at their saved address. */
export function scanTrustedWifiPresence(): Promise<string[]> {
  return diagnosticInvoke<string[]>("wifi_trusted_presence");
}

export function loadTrustedWifiDevices(): Promise<TrustedWifiDevice[]> {
  return diagnosticInvoke<TrustedWifiDevice[]>("wifi_trusted_devices");
}

export function trustWifiDevice(input: {
  deviceId?: string;
  advertisedName: string;
  alias: string;
  endpoint: string;
  productNumber: string | null;
  profileId?: number;
  lastConnectedAt: string;
  pairingPin?: string;
}): Promise<TrustedWifiDevice> {
  return diagnosticInvoke<TrustedWifiDevice>("wifi_trust_device", { request: input });
}

export function forgetTrustedWifiDevice(deviceId: string): Promise<void> {
  return diagnosticInvoke<void>("wifi_forget_trusted_device", { request: { deviceId } });
}

export function disconnectWifiDevice(endpoint: string): Promise<void> {
  return diagnosticInvoke<void>("wifi_disconnect", { request: { endpoint } });
}

export function startWifiStream(endpoint: string): Promise<void> {
  return diagnosticInvoke<void>("wifi_start_stream", { request: { endpoint } });
}

export function stopWifiStream(endpoint: string): Promise<void> {
  return diagnosticInvoke<void>("wifi_stop_stream", { request: { endpoint } });
}

export type WifiTelemetrySessionDeps = {
  connectWifiDevice: (input: WifiConnectInput) => Promise<WifiConnectedDevice>;
  disconnectWifiDevice: (endpoint: string) => Promise<void>;
  startWifiStream: (endpoint: string) => Promise<void>;
  getWifiStatus: (endpoint: string) => Promise<BleStatusEvent | null>;
};

export type TrustedWifiTelemetrySessionDeps = Omit<
  WifiTelemetrySessionDeps,
  "connectWifiDevice"
> & {
  connectTrustedWifiDevice: (deviceId: string) => Promise<WifiConnectedDevice>;
};

export type WifiTelemetrySession = {
  connected: WifiConnectedDevice;
  status: BleStatusEvent | null;
};

export class WifiStreamStartError extends Error {
  override cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "WifiStreamStartError";
    this.cause = cause;
  }
}

export async function establishWifiTelemetrySession(
  input: WifiConnectInput,
  deps: WifiTelemetrySessionDeps = {
    connectWifiDevice,
    disconnectWifiDevice,
    startWifiStream,
    getWifiStatus,
  },
): Promise<WifiTelemetrySession> {
  return establishConnectedWifiSession(() => deps.connectWifiDevice(input), deps);
}

export async function establishTrustedWifiTelemetrySession(
  deviceId: string,
  deps: TrustedWifiTelemetrySessionDeps = {
    connectTrustedWifiDevice,
    disconnectWifiDevice,
    startWifiStream,
    getWifiStatus,
  },
  onConnected?: (connected: WifiConnectedDevice) => void,
): Promise<WifiTelemetrySession> {
  return establishConnectedWifiSession(
    () => deps.connectTrustedWifiDevice(deviceId),
    deps,
    onConnected,
  );
}

async function establishConnectedWifiSession(
  connect: () => Promise<WifiConnectedDevice>,
  deps: Pick<
    WifiTelemetrySessionDeps,
    "disconnectWifiDevice" | "startWifiStream" | "getWifiStatus"
  >,
  onConnected?: (connected: WifiConnectedDevice) => void,
): Promise<WifiTelemetrySession> {
  const connected = await connect();
  try {
    // Profile 2 status is an event, not a returned snapshot. Prepare its receiver first.
    onConnected?.(connected);
    await deps.startWifiStream(connected.endpoint);
    const status = await deps.getWifiStatus(connected.endpoint);
    return { connected, status };
  } catch (error) {
    try {
      await deps.disconnectWifiDevice(connected.endpoint);
    } catch {
      // Best-effort cleanup; preserve the original telemetry startup failure for the UI.
    }
    throw new WifiStreamStartError(error instanceof Error ? error.message : String(error), error);
  }
}

export function getWifiStatus(endpoint: string): Promise<BleStatusEvent | null> {
  return diagnosticInvoke<BleStatusEvent | null>("wifi_get_status", { request: { endpoint } });
}

export function getWifiBattery(endpoint: string): Promise<BatteryDetails> {
  return diagnosticInvoke<BatteryDetails>("wifi_get_battery", { request: { endpoint } });
}

export function getWifiUsageTime(endpoint: string): Promise<UsageTimeDetails> {
  return diagnosticInvoke<UsageTimeDetails>("wifi_get_usage_time", { request: { endpoint } });
}

export function loadWifiHistory(
  endpoint: string,
  limit = 50,
): Promise<HistoricalLogRecord[]> {
  return diagnosticInvoke<HistoricalLogRecord[]>("wifi_load_history", {
    request: { endpoint, limit },
  });
}

export function loadWifiHistoryPage(
  endpoint: string,
  requestId: number,
  cursor: HistoryCursor | null,
  filters: HistoryFilters,
  pageSize = 10,
  scanSize = pageSize,
  countOnly = false,
  skipRecords = 0,
): Promise<HistoryPage> {
  return diagnosticInvoke<HistoryPage>("wifi_load_history_page", {
    request: { endpoint, requestId, cursor, filters, pageSize, scanSize, countOnly, skipRecords },
  });
}

export function loadWifiLogStorage(endpoint: string): Promise<LogStorageInfo> {
  return diagnosticInvoke<LogStorageInfo>("wifi_load_log_storage", { request: { endpoint } });
}

export function listenWifiConnectionState(
  listener: (event: WifiConnectionStateEvent) => void,
): Promise<UnlistenFn> {
  return listen<WifiConnectionStateEvent>("wifi-connection-state", (event) => listener(event.payload));
}

export function listenWifiStatus(
  listener: (event: BleStatusEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleStatusEvent>("wifi-status", (event) => listener(event.payload));
}

export function listenWifiStreamSample(
  listener: (event: BleStreamSampleEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleStreamSampleEvent>("wifi-stream-sample", (event) => listener(event.payload));
}

export function listenWifiTargets(
  listener: (event: BleTargetsEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleTargetsEvent>("wifi-targets", (event) => listener(event.payload));
}

export function listenWifiLogEvent(
  listener: (event: BleLogEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleLogEvent>("wifi-log-event", (event) => listener(event.payload));
}
