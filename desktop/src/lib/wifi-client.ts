import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  HistoricalLogRecord,
  WifiConnectedDevice,
  WifiConnectionStateEvent,
} from "./types";

export type WifiConnectInput = {
  host: string;
  port: number;
};

export function connectWifiDevice(input: WifiConnectInput): Promise<WifiConnectedDevice> {
  return invoke<WifiConnectedDevice>("wifi_connect", { request: input });
}

export function disconnectWifiDevice(endpoint: string): Promise<void> {
  return invoke<void>("wifi_disconnect", { request: { endpoint } });
}

export function startWifiStream(endpoint: string): Promise<void> {
  return invoke<void>("wifi_start_stream", { request: { endpoint } });
}

export function stopWifiStream(endpoint: string): Promise<void> {
  return invoke<void>("wifi_stop_stream", { request: { endpoint } });
}

export type WifiTelemetrySessionDeps = {
  connectWifiDevice: (input: WifiConnectInput) => Promise<WifiConnectedDevice>;
  disconnectWifiDevice: (endpoint: string) => Promise<void>;
  startWifiStream: (endpoint: string) => Promise<void>;
  getWifiStatus: (endpoint: string) => Promise<BleStatusEvent>;
};

export type WifiTelemetrySession = {
  connected: WifiConnectedDevice;
  status: BleStatusEvent;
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
  const connected = await deps.connectWifiDevice(input);
  try {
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

export function getWifiStatus(endpoint: string): Promise<BleStatusEvent> {
  return invoke<BleStatusEvent>("wifi_get_status", { request: { endpoint } });
}

export function loadWifiHistory(
  endpoint: string,
  limit = 50,
): Promise<HistoricalLogRecord[]> {
  return invoke<HistoricalLogRecord[]>("wifi_load_history", {
    request: { endpoint, limit },
  });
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
