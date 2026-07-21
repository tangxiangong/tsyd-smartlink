import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BleConnectedDevice,
  BleConnectionStateEvent,
  BleDevice,
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  BleWifiNetwork,
  BleWifiProvisionResult,
} from "./types";

export type BleConnectInput = {
  peripheralId: string;
  alias: string;
  advertisedName: string;
  lastConnectedAt: string;
  pairingPin: string;
};

export function scanBleDevices(): Promise<BleDevice[]> {
  return invoke<BleDevice[]>("ble_scan");
}

export function connectBleDevice(input: BleConnectInput): Promise<BleConnectedDevice> {
  return invoke<BleConnectedDevice>("ble_connect", { request: input });
}

export function scanWifiOverBle(peripheralId: string): Promise<BleWifiNetwork[]> {
  return invoke<BleWifiNetwork[]>("ble_wifi_scan", { request: { peripheralId } });
}

export function provisionWifiOverBle(
  peripheralId: string,
  ssid: string,
  password: string,
): Promise<BleWifiProvisionResult> {
  return invoke<BleWifiProvisionResult>("ble_wifi_provision", {
    request: { peripheralId, ssid, password },
  });
}

export type BleTelemetrySessionDeps = {
  connectBleDevice: (input: BleConnectInput) => Promise<BleConnectedDevice>;
  disconnectBleDevice: (peripheralId: string) => Promise<void>;
  startBleStream: (peripheralId: string) => Promise<void>;
};

export class BleStreamStartError extends Error {
  override cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = "BleStreamStartError";
    this.cause = cause;
  }
}

export async function establishBleTelemetrySession(
  input: BleConnectInput,
  deps: BleTelemetrySessionDeps = {
    connectBleDevice,
    disconnectBleDevice,
    startBleStream,
  },
): Promise<BleConnectedDevice> {
  const connected = await deps.connectBleDevice(input);
  try {
    await deps.startBleStream(connected.peripheralId);
  } catch (error) {
    try {
      await deps.disconnectBleDevice(connected.peripheralId);
    } catch {
      // Best-effort cleanup; preserve the original stream-start failure for the UI.
    }
    throw new BleStreamStartError(error instanceof Error ? error.message : String(error), error);
  }
  return connected;
}

export function disconnectBleDevice(peripheralId: string): Promise<void> {
  return invoke<void>("ble_disconnect", { request: { peripheralId } });
}

export function startBleStream(peripheralId: string): Promise<void> {
  return invoke<void>("ble_start_stream", { request: { peripheralId } });
}

export function stopBleStream(peripheralId: string): Promise<void> {
  return invoke<void>("ble_stop_stream", { request: { peripheralId } });
}

export function listenBleStatus(listener: (event: BleStatusEvent) => void): Promise<UnlistenFn> {
  return listen<BleStatusEvent>("ble-status", (event) => listener(event.payload));
}

export function listenBleStreamSample(
  listener: (event: BleStreamSampleEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleStreamSampleEvent>("ble-stream-sample", (event) => listener(event.payload));
}

export function listenBleTargets(listener: (event: BleTargetsEvent) => void): Promise<UnlistenFn> {
  return listen<BleTargetsEvent>("ble-targets", (event) => listener(event.payload));
}

export function listenBleLogEvent(listener: (event: BleLogEvent) => void): Promise<UnlistenFn> {
  return listen<BleLogEvent>("ble-log-event", (event) => listener(event.payload));
}

export function listenBleConnectionState(
  listener: (event: BleConnectionStateEvent) => void,
): Promise<UnlistenFn> {
  return listen<BleConnectionStateEvent>("ble-connection-state", (event) => listener(event.payload));
}
