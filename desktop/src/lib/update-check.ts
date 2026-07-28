import { relaunch } from "@tauri-apps/plugin-process";
import { check, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";

const CHECK_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

export type DownloadProgress = {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  finished: boolean;
};

export const initialDownloadProgress: DownloadProgress = {
  downloadedBytes: 0,
  totalBytes: null,
  percent: null,
  finished: false,
};

export type UpdateCheckResult = {
  currentVersion: string;
  latestVersion: string;
  notes: string | null;
  publishedAt: string | null;
  update: Update | null;
  updateAvailable: boolean;
};

function progressPercent(downloadedBytes: number, totalBytes: number | null) {
  if (!totalBytes || totalBytes <= 0) return null;
  return Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
}

export function reduceDownloadProgress(
  current: DownloadProgress,
  event: DownloadEvent,
): DownloadProgress {
  switch (event.event) {
    case "Started": {
      const totalBytes = event.data.contentLength ?? null;
      return {
        downloadedBytes: 0,
        totalBytes,
        percent: progressPercent(0, totalBytes),
        finished: false,
      };
    }
    case "Progress": {
      const downloadedBytes = current.downloadedBytes + event.data.chunkLength;
      return {
        ...current,
        downloadedBytes,
        percent: progressPercent(downloadedBytes, current.totalBytes),
      };
    }
    case "Finished":
      return {
        ...current,
        downloadedBytes: current.totalBytes ?? current.downloadedBytes,
        percent: 100,
        finished: true,
      };
  }
}

export async function checkForUpdates(currentVersion: string): Promise<UpdateCheckResult> {
  const update = await check({ timeout: CHECK_TIMEOUT_MS });
  if (!update) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      notes: null,
      publishedAt: null,
      update: null,
      updateAvailable: false,
    };
  }

  return {
    currentVersion: update.currentVersion,
    latestVersion: update.version,
    notes: update.body?.trim() || null,
    publishedAt: update.date ?? null,
    update,
    updateAvailable: true,
  };
}

export async function downloadInstallAndRestart(
  update: Update,
  onProgress: (progress: DownloadProgress) => void,
) {
  let progress = initialDownloadProgress;
  await update.downloadAndInstall((event) => {
    progress = reduceDownloadProgress(progress, event);
    onProgress(progress);
  }, { timeout: DOWNLOAD_TIMEOUT_MS });
  await relaunch();
}
