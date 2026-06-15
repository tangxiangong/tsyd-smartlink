import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WifiConnectedDevice, WifiConnectionStateEvent } from "./types";

export type WifiConnectInput = {
  host: string;
  port: number;
};

export function connectWifiDevice(input: WifiConnectInput): Promise<WifiConnectedDevice> {
  return invoke<WifiConnectedDevice>("wifi_connect", { request: input });
}

export function disconnectWifiDevice(): Promise<void> {
  return invoke<void>("wifi_disconnect");
}

export function startWifiStream(): Promise<void> {
  return invoke<void>("wifi_start_stream");
}

export function stopWifiStream(): Promise<void> {
  return invoke<void>("wifi_stop_stream");
}

export type WifiTelemetrySessionDeps = {
  connectWifiDevice: (input: WifiConnectInput) => Promise<WifiConnectedDevice>;
  disconnectWifiDevice: () => Promise<void>;
  startWifiStream: () => Promise<void>;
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
  },
): Promise<WifiConnectedDevice> {
  const connected = await deps.connectWifiDevice(input);
  try {
    await deps.startWifiStream();
  } catch (error) {
    try {
      await deps.disconnectWifiDevice();
    } catch {
      // Best-effort cleanup; preserve the original stream-start failure for the UI.
    }
    throw new WifiStreamStartError(error instanceof Error ? error.message : String(error), error);
  }
  return connected;
}

export function listenWifiConnectionState(
  listener: (event: WifiConnectionStateEvent) => void,
): Promise<UnlistenFn> {
  return listen<WifiConnectionStateEvent>("wifi-connection-state", (event) => listener(event.payload));
}
