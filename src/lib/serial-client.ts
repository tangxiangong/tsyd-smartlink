import { diagnosticInvoke } from "./runtime-log";
import { listen } from "./runtime-host";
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
/**
 * Reads a serial history page and optionally reports its scan progress.
 * @param endpoint Connected serial session ID.
 * @param requestId Unique history request identifier.
 * @param cursor Continuation cursor or null to start at the newest record.
 * @param filters Filters applied to the scanned records.
 * @param pageSize Maximum records to return.
 * @param scanSize Maximum records to scan.
 * @param countOnly Whether to count matching date buckets.
 * @param skipRecords Number of records to skip before reading.
 * @param onProgress Receives the number of validated records scanned in this request.
 * @returns The page and its continuation cursor.
 * @throws If event subscription or the native read fails.
 */
export async function loadSerialHistoryPage(
  endpoint: string,
  requestId: number,
  cursor: HistoryCursor | null,
  filters: HistoryFilters,
  pageSize: number,
  scanSize: number,
  countOnly = false,
  skipRecords = 0,
  onProgress?: (received: number) => void,
): Promise<HistoryPage> {
  const unsubscribe = onProgress && await listen<{
    endpoint: string; requestId: number; received: number;
  }>("serial-history-export-progress", ({ payload }) => {
    if (payload.endpoint === endpoint && payload.requestId === requestId) onProgress(payload.received);
  });
  try {
    return await diagnosticInvoke<HistoryPage>("serial_load_history_page", {
      request: { endpoint, requestId, cursor, filters, pageSize, scanSize, countOnly, skipRecords, reportProgress: Boolean(onProgress) },
    });
  } finally {
    unsubscribe?.();
  }
}
export const listenSerialConnection = (callback: (sessionId: string) => void) =>
  listen<{ sessionId: string }>("serial-connection-state", (event) =>
    callback(event.payload.sessionId),
  );
