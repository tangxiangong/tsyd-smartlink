import { diagnosticInvoke } from "./runtime-log";
import { listen } from "@tauri-apps/api/event";
import type {
  HistoryCursor,
  HistoryFilters,
  HistoryPage,
  LogStorageInfo,
} from "./types";
export type SerialConnectInput = {
  portName: string;
  profileId: number;
  pairingPin: string;
};
export type SerialConnected = {
  id: string;
  portName: string;
  profileId: number;
  firmware: string;
  productNumber: string;
};
export const serialPorts = () => diagnosticInvoke<string[]>("serial_ports");
export const connectSerial = (request: SerialConnectInput) =>
  diagnosticInvoke<SerialConnected>("serial_connect", { request });
export const disconnectSerial = (id: string) =>
  diagnosticInvoke<void>("serial_disconnect", { id });
export const loadSerialLogStorage = (id: string) =>
  diagnosticInvoke<LogStorageInfo>("serial_load_log_storage", { id });
export const loadSerialHistoryPage = (
  endpoint: string,
  requestId: number,
  cursor: HistoryCursor | null,
  filters: HistoryFilters,
  pageSize: number,
  scanSize: number,
  countOnly = false,
  skipRecords = 0,
) =>
  diagnosticInvoke<HistoryPage>("serial_load_history_page", {
    request: { endpoint, requestId, cursor, filters, pageSize, scanSize, countOnly, skipRecords },
  });
export const listenSerialConnection = (callback: (sessionId: string) => void) =>
  listen<{ sessionId: string }>("serial-connection-state", (event) =>
    callback(event.payload.sessionId),
  );
