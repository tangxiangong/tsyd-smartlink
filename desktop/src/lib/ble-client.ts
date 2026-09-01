import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BleConnectedDevice,
  BatteryDetails,
  BleConnectionStateEvent,
  BleDevice,
  BleLogEvent,
  BleStatusEvent,
  BleStreamSampleEvent,
  BleTargetsEvent,
  BleWifiNetwork,
  BleWifiProvisionResult,
  CurrentWifiNetwork,
  HistoricalLogRecord,
  HistoryCursor,
  HistoryFilters,
  HistoryPage,
  LogStorageInfo,
  TrustedBleDevice,
} from "./types";

export type BleConnectInput = {
  peripheralId: string;
  alias: string;
  advertisedName: string;
  lastConnectedAt: string;
  pairingPin?: string;
  /**
   * Allows this connection to read or write the Bluetooth trusted store. New
   * PIN connections must pass the user's explicit choice; trusted reconnects
   * pass true, while Wi-Fi onboarding always passes false.
   */
  rememberTrust: boolean;
  /** False only for the short-lived BLE transport used during Wi-Fi onboarding. */
  telemetrySession?: boolean;
};

export type BleConnectAttemptResult = "connected" | "pairing-required" | "failed";

const pairingPinRequiredPrefix = "PAIRING_PIN_REQUIRED:";

export class BlePairingPinRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlePairingPinRequiredError";
  }
}

export function normalizeBleConnectError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith(pairingPinRequiredPrefix)) {
    return new BlePairingPinRequiredError(message.slice(pairingPinRequiredPrefix.length));
  }
  return error;
}

export function scanBleDevices(): Promise<BleDevice[]> {
  return invoke<BleDevice[]>("ble_scan");
}

export function loadTrustedBleDevices(): Promise<TrustedBleDevice[]> {
  return invoke<TrustedBleDevice[]>("ble_trusted_devices");
}

export async function connectBleDevice(input: BleConnectInput): Promise<BleConnectedDevice> {
  try {
    return await invoke<BleConnectedDevice>("ble_connect", { request: input });
  } catch (error) {
    throw normalizeBleConnectError(error);
  }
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

export function getCurrentWifiNetwork(): Promise<CurrentWifiNetwork> {
  return invoke<CurrentWifiNetwork>("current_wifi_network");
}

export function provisionCurrentWifiOverBle(
  peripheralId: string,
): Promise<BleWifiProvisionResult> {
  return invoke<BleWifiProvisionResult>("ble_wifi_provision_current", {
    request: { peripheralId },
  });
}

export type BleTelemetrySessionDeps = {
  connectBleDevice: (input: BleConnectInput) => Promise<BleConnectedDevice>;
  disconnectBleDevice: (peripheralId: string) => Promise<void>;
  startBleStream: (peripheralId: string) => Promise<void>;
  getBleStatus: (peripheralId: string) => Promise<BleStatusEvent | null>;
};

export type BleTelemetrySession = {
  connected: BleConnectedDevice;
  status: BleStatusEvent | null;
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
    getBleStatus,
  },
): Promise<BleTelemetrySession> {
  const connected = await deps.connectBleDevice(input);
  try {
    await deps.startBleStream(connected.peripheralId);
    const status = await deps.getBleStatus(connected.peripheralId);
    return { connected, status };
  } catch (error) {
    try {
      await deps.disconnectBleDevice(connected.peripheralId);
    } catch {
      // Best-effort cleanup; preserve the original telemetry startup failure for the UI.
    }
    throw new BleStreamStartError(error instanceof Error ? error.message : String(error), error);
  }
}

export function disconnectBleDevice(peripheralId: string): Promise<void> {
  return invoke<void>("ble_disconnect", { request: { peripheralId } });
}

export function forgetBleDevice(peripheralId: string): Promise<void> {
  return invoke<void>("ble_forget", { request: { peripheralId } });
}

export function startBleStream(peripheralId: string): Promise<void> {
  return invoke<void>("ble_start_stream", { request: { peripheralId } });
}

export function stopBleStream(peripheralId: string): Promise<void> {
  return invoke<void>("ble_stop_stream", { request: { peripheralId } });
}

export function getBleStatus(peripheralId: string): Promise<BleStatusEvent | null> {
  return invoke<BleStatusEvent | null>("ble_get_status", { request: { peripheralId } });
}

export function getBleBattery(peripheralId: string): Promise<BatteryDetails> {
  return invoke<BatteryDetails>("ble_get_battery", { request: { peripheralId } });
}

export function loadBleHistory(
  peripheralId: string,
  limit = 50,
): Promise<HistoricalLogRecord[]> {
  return invoke<HistoricalLogRecord[]>("ble_load_history", {
    request: { peripheralId, limit },
  });
}

export function loadBleHistoryPage(
  peripheralId: string,
  requestId: number,
  cursor: HistoryCursor | null,
  filters: HistoryFilters,
  pageSize = 10,
  scanSize = pageSize,
): Promise<HistoryPage> {
  return invoke<HistoryPage>("ble_load_history_page", {
    request: { peripheralId, requestId, cursor, filters, pageSize, scanSize },
  });
}

export function loadBleLogStorage(peripheralId: string): Promise<LogStorageInfo> {
  return invoke<LogStorageInfo>("ble_load_log_storage", { request: { peripheralId } });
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
