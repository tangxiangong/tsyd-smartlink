import type { DeviceProfile } from "$lib/device-kernel/types";
import { useCallback, useEffect, useRef, useState } from "react";
import LogsPage from "$lib/components/LogsPage";
import { useI18n } from "$lib/i18n-react";
import type { Locale } from "$lib/i18n";
import type { HistoryCursor, HistoryFilters, HistoryPage, LogStorageInfo, MachineLog } from "$lib/types";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { loadBleHistoryPage, loadBleLogStorage } from "$lib/ble-client";
import { loadWifiHistoryPage, loadWifiLogStorage } from "$lib/wifi-client";
import { countMatchingHistoryRecords, historicalLogToMachineLog, historyFiltersActive, loadMatchingHistoryPage, machineLogMatchesKeyword } from "$lib/historical-logs";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
const HISTORY_PAGE_SIZE = 10;
const HISTORY_EXPORT_BATCH_SIZE = 50;
let nextHistoryRequestId = 1;

function allocateHistoryRequestId() {
  return nextHistoryRequestId++;
}

function historyTotalPages(totalRecords: number | null | undefined) {
  return Math.max(1, Math.ceil(Math.max(0, totalRecords ?? 0) / HISTORY_PAGE_SIZE));
}

function historyTargetPage(
  action: "reset" | "next" | "previous" | number,
  currentPage: number,
  totalPages: number | null,
) {
  const requested = typeof action === "number"
    ? action
    : action === "next" ? currentPage + 1 : action === "previous" ? currentPage - 1 : 1;
  return Math.max(1, totalPages === null ? requested : Math.min(requested, totalPages));
}


export default function DeviceHistoryView({ profile, active, connected, previewData }: { profile: DeviceProfile; active: boolean; connected: boolean; previewData?: { logs: MachineLog[]; storage: LogStorageInfo } }) {
  const { locale } = useI18n();
  const isLocalSession = previewData !== undefined;
  const connectionState = connected ? "connected" : "disconnected";
  const [logStorageOverride, setLogStorageOverride] = useState<LogStorageInfo | null>(null);
  const [logStorageStatusOverride, setLogStorageStatusOverride] = useState<LogStorageStatus | null>(null);
  const [logStorageError, setLogStorageError] = useState<string | null>(null);
  const logStorageGeneration = useRef(0);
  const [historyLogs, setHistoryLogs] = useState<MachineLog[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyQueryingPage, setHistoryQueryingPage] = useState(1);
  const [historyNextCursor, setHistoryNextCursor] = useState<HistoryCursor | null>(null);
  const [historyTotalPageCount, setHistoryTotalPageCount] = useState<number | null>(1);
  const [historyTotalRecordCount, setHistoryTotalRecordCount] = useState<number | null>(null);
  const [historyCountLoading, setHistoryCountLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyCursors = useRef<Array<HistoryCursor | null>>([null]);
  const historyGeneration = useRef(0);
  const storedLogCount = logStorageOverride?.totalRecords ?? null;
  const loadHistoryChunk = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    pageSize: number,
  ) => {
    const requestId = allocateHistoryRequestId();
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, deviceFilters, pageSize, HISTORY_EXPORT_BATCH_SIZE);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, profile.profileId))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor };
  }, [profile.address, profile.transport]);

  const queryHistory = useCallback(async (
    filters: HistoryFilters,
    action: "reset" | "next" | "previous" | number,
  ) => {
    if (isLocalSession) return;
    const targetPage = historyTargetPage(action, historyPage, historyTotalPageCount);
    if (action === "next" && historyNextCursor) historyCursors.current[targetPage - 1] = historyNextCursor;
    if (action === "reset") historyCursors.current = [null];
    const generation = ++historyGeneration.current;
    setHistoryQueryingPage(targetPage);
    setHistoryLoading(true);
    setHistoryError(null);
    if (action === "reset") {
      setHistoryLogs([]);
      setHistoryNextCursor(null);
      setHistoryPage(1);
      setHistoryCountLoading(false);
      setHistoryTotalRecordCount(historyFiltersActive(filters) ? null : storedLogCount);
      setHistoryTotalPageCount(historyFiltersActive(filters) ? null : historyTotalPages(storedLogCount));
    }
    try {
      let cursor = historyCursors.current[targetPage - 1];
      if (cursor === undefined) {
        let cachedPageIndex = historyCursors.current.length - 1;
        let walkingCursor = historyCursors.current[cachedPageIndex] ?? null;
        while (cachedPageIndex < targetPage - 1) {
          if (cachedPageIndex > 0 && walkingCursor === null) break;
          const skipped = await loadMatchingHistoryPage(
            walkingCursor,
            HISTORY_PAGE_SIZE,
            (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
          );
          if (historyGeneration.current !== generation) return;
          cachedPageIndex += 1;
          walkingCursor = skipped.nextCursor;
          historyCursors.current[cachedPageIndex] = walkingCursor;
        }
        cursor = historyCursors.current[targetPage - 1];
      }
      if (cursor === undefined) throw new Error("History page cursor unavailable");
      const result = await loadMatchingHistoryPage(
        cursor,
        HISTORY_PAGE_SIZE,
        (chunkCursor, remaining) => loadHistoryChunk(filters, chunkCursor, remaining),
      );
      if (historyGeneration.current !== generation) return;
      historyCursors.current[targetPage] = result.nextCursor;
      setHistoryLogs(result.logs);
      setHistoryNextCursor(result.nextCursor);
      setHistoryPage(targetPage);
      if (action === "reset" && historyFiltersActive(filters)) {
        setHistoryCountLoading(true);
        const matchingRecords = await countMatchingHistoryRecords(
          (chunkCursor) => loadHistoryChunk(filters, chunkCursor, HISTORY_EXPORT_BATCH_SIZE),
        );
        if (historyGeneration.current !== generation) return;
        setHistoryTotalRecordCount(matchingRecords);
        setHistoryTotalPageCount(historyTotalPages(matchingRecords));
      }
    } catch (error) {
      if (historyGeneration.current === generation) {
        void recordUiErrorDiagnosticEvent("logHistory", error);
        setHistoryError(userFacingErrorText(locale, error, "logHistory"));
      }
    } finally {
      if (historyGeneration.current === generation) {
        setHistoryLoading(false);
        setHistoryCountLoading(false);
      }
    }
  }, [historyNextCursor, historyPage, historyTotalPageCount, isLocalSession, loadHistoryChunk, locale, storedLogCount]);

  const loadHistoryExportPage = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    _exportLocale: Locale,
  ) => {
    const requestId = allocateHistoryRequestId();
    historyGeneration.current += 1;
    setHistoryLoading(false);
    setHistoryError(null);
    const deviceFilters = { ...filters, query: "" };
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, deviceFilters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, deviceFilters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, profile.profileId))
      .filter((log) => machineLogMatchesKeyword(log, filters.query));
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords };
  }, [profile.address, profile.transport]);

  const refreshLogStorage = useCallback(async () => {
    if (isLocalSession) return;
    const generation = ++logStorageGeneration.current;
    setLogStorageStatusOverride("loading");
    setLogStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : await loadWifiLogStorage(profile.address);
      if (logStorageGeneration.current !== generation) return;
      setLogStorageOverride(info);
      setLogStorageStatusOverride("ready");
      return info;
    } catch (error) {
      if (logStorageGeneration.current !== generation) return;
      void recordUiErrorDiagnosticEvent("logStorage", error);
      setLogStorageError(userFacingErrorText(locale, error, "logStorage"));
      setLogStorageStatusOverride("failed");
      return null;
    }
  }, [isLocalSession, locale, profile.address, profile.transport]);

  const refreshLogs = useCallback(async (filters: HistoryFilters) => {
    await queryHistory(filters, "reset");
  }, [queryHistory]);

  useEffect(() => {
    if (!active || isLocalSession || connectionState !== "connected") return;
    void refreshLogStorage().then((info) => {
      if (info) {
        setHistoryTotalRecordCount(info.totalRecords);
        setHistoryTotalPageCount(historyTotalPages(info.totalRecords));
      }
    });
  }, [active, connectionState, isLocalSession, refreshLogStorage]);


return (        <LogsPage
          active={active && connectionState === "connected"}
          exportAvailable={connectionState === "connected"}
          logs={previewData?.logs ?? historyLogs}
          showStorage
          showFilters={false}
          exportContext={{
            deviceAlias: profile.alias,
            productNumber: profile.productNumber,
            advertisedName: profile.advertisedName,
            profileId: profile.profileId,
            transport: profile.transport,
            address: profile.address,
            firmware: profile.firmware,
            protocolVersion: profile.protocolVersion,
          }}
          storage={previewData?.storage ?? logStorageOverride}
          storageStatus={previewData ? "ready" : logStorageStatusOverride ?? "loading"}
          storageError={logStorageError}
          onRefreshStorage={() => void refreshLogStorage()}
          onRefreshHistory={isLocalSession ? undefined : refreshLogs}
          remoteHistory={isLocalSession ? undefined : {
            page: historyPage,
            queryingPage: historyQueryingPage,
            totalPages: historyTotalPageCount,
            totalRecords: historyTotalRecordCount,
            counting: historyCountLoading,
            hasPrevious: historyPage > 1,
            hasNext: historyNextCursor !== null,
            loading: historyLoading,
            error: historyError,
            onQuery: queryHistory,
            loadExportPage: loadHistoryExportPage,
          }}
        />);
}
