import { loadSerialHistoryPage, loadSerialLogStorage } from "$lib/serial-client";
import { localizeCprLog } from "$lib/cpr-log-i18n";
import type { DeviceProfile } from "$lib/device-kernel/types";
import { useCallback, useEffect, useRef, useState } from "react";
import LogsPage from "$lib/components/LogsPage";
import { useI18n } from "$lib/i18n-react";
import type { Locale } from "$lib/i18n";
import type { HistoryCursor, HistoryFilters, HistoryPage, LogStorageInfo, MachineLog } from "$lib/types";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { loadBleHistoryPage, loadBleLogStorage } from "$lib/ble-client";
import { loadWifiHistoryPage, loadWifiLogStorage } from "$lib/wifi-client";
import { historyPageStart, historyCountSource, countMatchingHistoryRecords, historicalLogToMachineLog, historyFiltersActive, loadMatchingHistoryPage } from "$lib/historical-logs";
import { recordUiErrorDiagnosticEvent } from "$lib/tauri-commands";
import { userFacingErrorText } from "$lib/user-facing-error";
export const HISTORY_PAGE_SIZE = 10;
export const HISTORY_EXPORT_BATCH_SIZE = 50;
let nextHistoryRequestId = 1;

function allocateHistoryRequestId() {
  return nextHistoryRequestId++;
}

export function historyTotalPages(totalRecords: number | null | undefined) {
  if (totalRecords == null) return null;
  return Math.max(1, Math.ceil(Math.max(0, totalRecords ?? 0) / HISTORY_PAGE_SIZE));
}

export function historyTargetPage(
  action: "reset" | "next" | "previous" | number,
  currentPage: number,
  totalPages: number | null,
) {
  const requested = typeof action === "number"
    ? action
    : action === "next" ? currentPage + 1 : action === "previous" ? currentPage - 1 : 1;
  return Math.max(1, totalPages === null ? requested : Math.min(requested, totalPages));
}

type Props = {
  profile: DeviceProfile;
  active: boolean;
  connected: boolean;
  initialStorage?: LogStorageInfo | null;
  initialStorageStatus?: LogStorageStatus;
  localLogs?: MachineLog[];
};

export default function DeviceHistoryView({ profile, active, connected, initialStorage = null, initialStorageStatus = "loading", localLogs }: Props) {
  const isLocalSession = localLogs !== undefined;
  const { locale } = useI18n();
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
  const currentFilters = useRef<HistoryFilters | null>(null);
  useEffect(() => () => {
    historyGeneration.current += 1;
    logStorageGeneration.current += 1;
  }, [profile.sessionId]);
  const storedLogCount = (logStorageOverride ?? initialStorage)?.totalRecords ?? null;
  const loadHistoryChunk = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    pageSize: number,
    countOnly = false,
    skipRecords = 0,
  ) => {
    const requestId = allocateHistoryRequestId();
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, filters, pageSize, HISTORY_EXPORT_BATCH_SIZE, countOnly, skipRecords)
      : profile.transport === "serial" ? await loadSerialHistoryPage(profile.address, requestId, cursor, filters, pageSize, HISTORY_EXPORT_BATCH_SIZE, countOnly, skipRecords)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, filters, pageSize, HISTORY_EXPORT_BATCH_SIZE, countOnly, skipRecords);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, profile.profileId))
      .map((log) => profile.profileId === 1 ? localizeCprLog(log, locale) : log);
    return { logs, nextCursor: result.nextCursor, countedRecords: result.countedRecords };
  }, [locale, profile.profileId, profile.address, profile.transport]);

  const queryHistory = useCallback(async (
    filters: HistoryFilters,
    action: "reset" | "next" | "previous" | number,
  ) => {
    if (isLocalSession || !connected) return;
    const targetPage = historyTargetPage(action, historyPage, historyTotalPageCount);
    if (action === "next" && historyNextCursor) historyCursors.current[targetPage - 1] = historyNextCursor;
    if (action === "reset") {
      historyCursors.current = [null];
      currentFilters.current = filters;
    }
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
    const loadCurrentChunk = (cursor: HistoryCursor | null, pageSize: number, countOnly = false, skipRecords = 0) => {
      if (historyGeneration.current !== generation) throw new Error("History query superseded");
      return loadHistoryChunk(filters, cursor, pageSize, countOnly, skipRecords);
    };
    const countSource = historyCountSource(filters, profile.profileId);
    const metadataOnly = countSource === "days";
    try {
      let cursor = historyCursors.current[targetPage - 1];
      let skipRecords = 0;
      if (cursor === undefined && metadataOnly) {
        const start = historyPageStart(historyCursors.current, targetPage - 1, HISTORY_PAGE_SIZE);
        cursor = start.cursor;
        skipRecords = start.skipRecords;
      } else if (cursor === undefined) {
        let cachedPageIndex = historyCursors.current.length - 1;
        let walkingCursor = historyCursors.current[cachedPageIndex] ?? null;
        while (cachedPageIndex < targetPage - 1) {
          if (cachedPageIndex > 0 && walkingCursor === null) break;
          const skipped = await loadMatchingHistoryPage(
            walkingCursor,
            HISTORY_PAGE_SIZE,
            (chunkCursor, remaining) => loadCurrentChunk(chunkCursor, remaining),
          );
          if (historyGeneration.current !== generation) return;
          cachedPageIndex += 1;
          walkingCursor = skipped.nextCursor;
          historyCursors.current[cachedPageIndex] = walkingCursor;
        }
        cursor = historyCursors.current[targetPage - 1];
      }
      if (cursor === undefined || (targetPage > 1 && cursor === null && skipRecords === 0)) throw new Error("History page cursor unavailable");
      const result = await loadMatchingHistoryPage(
        cursor,
        HISTORY_PAGE_SIZE,
        (chunkCursor, remaining) => {
          const skip = skipRecords;
          skipRecords = 0;
          return loadCurrentChunk(chunkCursor, remaining, false, skip);
        },
      );
      if (historyGeneration.current !== generation) return;
      historyCursors.current[targetPage] = result.nextCursor;
      setHistoryLogs(result.logs);
      setHistoryNextCursor(result.nextCursor);
      setHistoryPage(targetPage);
      setHistoryLoading(false);
      if (action === "reset" && historyFiltersActive(filters)) {
        setHistoryCountLoading(true);
        let matchingRecords: number;
        if (countSource === "modules") {
          const info = profile.transport === "bluetooth"
            ? await loadBleLogStorage(profile.address)
            : profile.transport === "serial" ? await loadSerialLogStorage(profile.address)
            : await loadWifiLogStorage(profile.address);
          matchingRecords = info.moduleRecords[filters.moduleId! - 1];
          if (!Number.isInteger(matchingRecords) || matchingRecords < 0) throw new Error("日志模块统计无效");
        } else {
          matchingRecords = await countMatchingHistoryRecords(
            (chunkCursor) => loadCurrentChunk(chunkCursor, HISTORY_EXPORT_BATCH_SIZE, metadataOnly),
            metadataOnly ? undefined : result,
          );
        }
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
  }, [connected, isLocalSession, historyNextCursor, historyPage, historyTotalPageCount, loadHistoryChunk, locale, storedLogCount, profile.profileId, profile.transport, profile.address]);

  const loadHistoryExportPage = useCallback(async (
    filters: HistoryFilters,
    cursor: HistoryCursor | null,
    exportLocale: Locale,
  ) => {
    const requestId = allocateHistoryRequestId();
    historyGeneration.current += 1;
    setHistoryLoading(false);
    setHistoryCountLoading(false);
    setHistoryError(null);
    const result: HistoryPage = profile.transport === "bluetooth"
      ? await loadBleHistoryPage(profile.address, requestId, cursor, filters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE)
      : profile.transport === "serial" ? await loadSerialHistoryPage(profile.address, requestId, cursor, filters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE)
      : await loadWifiHistoryPage(profile.address, requestId, cursor, filters, HISTORY_EXPORT_BATCH_SIZE, HISTORY_EXPORT_BATCH_SIZE);
    const logs = result.records
      .map((record) => historicalLogToMachineLog(record, profile.profileId))
      .map((log) => profile.profileId === 1 ? localizeCprLog(log, exportLocale) : log);
    return { logs, nextCursor: result.nextCursor, scannedRecords: result.scannedRecords };
  }, [profile.profileId, profile.address, profile.transport]);

  const refreshLogStorage = useCallback(async () => {
    if (isLocalSession || !connected) return null;
    const generation = ++logStorageGeneration.current;
    setLogStorageStatusOverride("loading");
    setLogStorageError(null);
    try {
      const info = profile.transport === "bluetooth"
        ? await loadBleLogStorage(profile.address)
        : profile.transport === "serial" ? await loadSerialLogStorage(profile.address)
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
  }, [connected, isLocalSession, locale, profile.address, profile.transport]);

  const refreshLogs = useCallback(async (filters: HistoryFilters) => {
    const generation = historyGeneration.current;
    const info = await refreshLogStorage();
    if (generation !== historyGeneration.current) return;
    await queryHistory(filters, "reset");
    if (historyGeneration.current !== generation + 1) return;
    if (info && !historyFiltersActive(filters)) {
      setHistoryTotalRecordCount(info.totalRecords);
      setHistoryTotalPageCount(historyTotalPages(info.totalRecords));
    }
  }, [profile.profileId, queryHistory, refreshLogStorage]);

  useEffect(() => {
    if (!active || isLocalSession || profile.profileId === 1 || connectionState !== "connected") return;
    void refreshLogStorage();
  }, [active, isLocalSession, profile.profileId, connectionState, refreshLogStorage]);

  useEffect(() => {
    if (!currentFilters.current || !historyFiltersActive(currentFilters.current)) {
      setHistoryTotalRecordCount(storedLogCount);
      setHistoryTotalPageCount(historyTotalPages(storedLogCount));
    }
  }, [storedLogCount]);

  useEffect(() => {
    if (!active || !connected) {
      historyGeneration.current += 1;
      setHistoryLoading(false);
      setHistoryCountLoading(false);
    }
  }, [active, connected]);

  return (
    <LogsPage
          active={active && connectionState === "connected"}
          exportAvailable={connectionState === "connected" && !isLocalSession}
          logs={localLogs ?? historyLogs.map((log) => profile.profileId === 1 ? localizeCprLog(log, locale) : log)}
          showStorage={!isLocalSession}
          showFilters={!isLocalSession && profile.profileId !== 3}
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
          storage={logStorageOverride ?? initialStorage}
          storageStatus={logStorageStatusOverride ?? initialStorageStatus}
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
            hasNext: historyNextCursor !== null && (historyTotalPageCount === null || historyPage < historyTotalPageCount),
            loading: historyLoading,
            error: historyError,
            onQuery: queryHistory,
            loadExportPage: loadHistoryExportPage,
          }}
    />
  );
}
