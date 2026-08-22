import { useCallback, useEffect, useRef, useState } from "react";
import { recordUiErrorDiagnosticEvent } from "./tauri-commands";
import {
  checkForUpdates,
  downloadInstallAndRestart,
  initialDownloadProgress,
  type DownloadProgress,
  type UpdateCheckResult,
} from "$lib/update-check";

const STARTUP_CHECK_DELAY_MS = 8_000;
const PERIODIC_CHECK_INTERVAL_MS = 6 * 60 * 60_000;

export type AppUpdaterState = {
  checking: boolean;
  downloading: boolean;
  failed: boolean;
  installFailed: boolean;
  open: boolean;
  progress: DownloadProgress;
  result: UpdateCheckResult | null;
};

export function shouldOpenUpdateDialog(
  currentOpen: boolean,
  manual: boolean,
  updateAvailable: boolean,
) {
  return currentOpen || manual || updateAvailable;
}

export function useAppUpdater(version: string | null) {
  const [state, setState] = useState<AppUpdaterState>({
    checking: false,
    downloading: false,
    failed: false,
    installFailed: false,
    open: false,
    progress: initialDownloadProgress,
    result: null,
  });
  const checkingRef = useRef(false);
  const resultRef = useRef<UpdateCheckResult | null>(null);

  const replaceResult = useCallback((next: UpdateCheckResult | null) => {
    const previous = resultRef.current;
    resultRef.current = next;
    if (previous?.update && previous.update !== next?.update) {
      void previous.update.close();
    }
  }, []);

  const checkNow = useCallback(async (manual: boolean) => {
    if (!version || checkingRef.current) return;
    checkingRef.current = true;
    if (manual) {
      setState((current) => ({
        ...current,
        checking: true,
        failed: false,
        installFailed: false,
        open: true,
        progress: initialDownloadProgress,
      }));
    }

    try {
      const result = await checkForUpdates(version);
      replaceResult(result);
      setState((current) => ({
        ...current,
        checking: false,
        failed: false,
        open: shouldOpenUpdateDialog(current.open, manual, result.updateAvailable),
        result,
      }));
    } catch (error) {
      void recordUiErrorDiagnosticEvent("updateCheck", error);
      if (manual) {
        replaceResult(null);
        setState((current) => ({
          ...current,
          checking: false,
          failed: true,
          result: null,
        }));
      }
    } finally {
      checkingRef.current = false;
    }
  }, [replaceResult, version]);

  const close = useCallback(() => {
    if (state.downloading) return;
    replaceResult(null);
    setState((current) => ({ ...current, open: false, result: null }));
  }, [replaceResult, state.downloading]);

  const install = useCallback(async () => {
    const update = resultRef.current?.update;
    if (!update) return;

    setState((current) => ({
      ...current,
      downloading: true,
      installFailed: false,
      progress: initialDownloadProgress,
    }));
    try {
      await downloadInstallAndRestart(update, (progress) => {
        setState((current) => ({ ...current, progress }));
      });
    } catch (error) {
      void recordUiErrorDiagnosticEvent("updateInstall", error);
      setState((current) => ({
        ...current,
        downloading: false,
        installFailed: true,
      }));
    }
  }, []);

  useEffect(() => {
    if (!version) return;
    const startupTimer = window.setTimeout(() => void checkNow(false), STARTUP_CHECK_DELAY_MS);
    const periodicTimer = window.setInterval(
      () => void checkNow(false),
      PERIODIC_CHECK_INTERVAL_MS,
    );
    return () => {
      window.clearTimeout(startupTimer);
      window.clearInterval(periodicTimer);
    };
  }, [checkNow, version]);

  useEffect(() => () => {
    if (resultRef.current?.update) void resultRef.current.update.close();
  }, []);

  return {
    ...state,
    checkNow,
    close,
    install,
  };
}
