import { logRuntime, logError } from "./runtime-log";
import { useCallback, useEffect, useRef, useState } from "react";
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

export function useAppUpdater(version: string | null, onAutomaticUpdate?: (result: UpdateCheckResult) => void) {
  const [state, setState] = useState<AppUpdaterState>({
    checking: false,
    downloading: false,
    failed: false,
    installFailed: false,
    open: false,
    progress: initialDownloadProgress,
    result: null,
  });
  const checkPromise = useRef<Promise<UpdateCheckResult | null> | null>(null);
  const manualCheck = useRef(false);
  const installing = useRef(false);
  const automaticUpdate = useRef(onAutomaticUpdate);
  automaticUpdate.current = onAutomaticUpdate;
  const resultRef = useRef<UpdateCheckResult | null>(null);

  const replaceResult = useCallback((next: UpdateCheckResult | null) => {
    const previous = resultRef.current;
    resultRef.current = next;
    if (previous?.update && previous.update !== next?.update) {
      void previous.update.close();
    }
  }, []);

  const checkNow = useCallback((manual: boolean): Promise<UpdateCheckResult | null> => {
    if (!version || installing.current) return Promise.resolve(null);
    manualCheck.current ||= manual;
    setState((current) => ({ ...current, checking: true,
      failed: manual ? false : current.failed, installFailed: manual ? false : current.installFailed,
      open: current.open || manual, progress: manual ? initialDownloadProgress : current.progress }));
    if (checkPromise.current) return checkPromise.current;
    checkPromise.current = (async () => {
      const context = { operationId: crypto.randomUUID() };
      const started = performance.now();
      logRuntime("update.check.started", { currentVersion: version, manual }, context);
      try {
        const result = await checkForUpdates(version);
        replaceResult(result);
        logRuntime("update.check.succeeded", { currentVersion: version, latestVersion: result.latestVersion, available: result.updateAvailable, elapsedMs: Math.round(performance.now() - started) }, context);
        setState((current) => ({ ...current, checking: false, failed: false,
          open: shouldOpenUpdateDialog(current.open, manualCheck.current, result.updateAvailable), result }));
        if (!manualCheck.current && result.updateAvailable) automaticUpdate.current?.(result);
        return result;
      } catch (error) {
        logError("update.check.failed", error, context);
        const failed = manualCheck.current;
        if (failed) replaceResult(null);
        setState((current) => ({ ...current, checking: false,
          failed: failed || current.failed, result: failed ? null : current.result }));
        return null;
      } finally {
        checkPromise.current = null;
        manualCheck.current = false;
      }
    })();
    return checkPromise.current;
  }, [replaceResult, version]);

  const close = useCallback(() => {
    if (state.downloading) return;
    replaceResult(null);
    setState((current) => ({ ...current, open: false, result: null }));
  }, [replaceResult, state.downloading]);

  const install = useCallback(async (expected?: UpdateCheckResult): Promise<boolean> => {
    const update = resultRef.current?.update;
    if (!update || installing.current || checkPromise.current || (expected && expected !== resultRef.current)) return false;
    installing.current = true;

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
      return true;
    } catch {
      // The installer records the failure with the same operation ID as its start.
      setState((current) => ({
        ...current,
        downloading: false,
        installFailed: true,
      }));
      return false;
    } finally { installing.current = false; }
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
