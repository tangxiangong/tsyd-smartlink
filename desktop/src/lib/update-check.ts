import { invoke } from "@tauri-apps/api/core";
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

export type LatestReleaseInfo = {
  version: string;
  notes: string | null;
  publishedAt: string | null;
};

export type UpdateCheckDependencies = {
  check: (options: { timeout: number }) => Promise<Update | null>;
  latestReleaseInfo: () => Promise<LatestReleaseInfo>;
};

const defaultUpdateCheckDependencies: UpdateCheckDependencies = {
  check: (options) => check(options),
  latestReleaseInfo: () => invoke<LatestReleaseInfo>("latest_release_info"),
};

const hiddenReleaseNoteSections = new Set(["完整变更", "full changelog"]);

export function releaseNotesForDisplay(notes: string | null | undefined) {
  if (!notes) return null;

  const visibleLines: string[] = [];
  let hiddenHeadingLevel: number | null = null;

  for (const line of notes.split(/\r?\n/)) {
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      const headingLevel = heading[1].length;
      if (hiddenHeadingLevel !== null && headingLevel <= hiddenHeadingLevel) {
        hiddenHeadingLevel = null;
      }
      if (hiddenReleaseNoteSections.has(heading[2].trim().toLowerCase())) {
        hiddenHeadingLevel = headingLevel;
        continue;
      }
    }

    if (hiddenHeadingLevel === null) visibleLines.push(line);
  }

  return visibleLines.join("\n").trim() || null;
}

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

export async function checkForUpdates(
  currentVersion: string,
  dependencies = defaultUpdateCheckDependencies,
): Promise<UpdateCheckResult> {
  const update = await dependencies.check({ timeout: CHECK_TIMEOUT_MS });
  if (!update) {
    const latest = await dependencies.latestReleaseInfo();
    return {
      currentVersion,
      latestVersion: latest.version,
      notes: releaseNotesForDisplay(latest.notes),
      publishedAt: latest.publishedAt,
      update: null,
      updateAvailable: false,
    };
  }

  return {
    currentVersion: update.currentVersion,
    latestVersion: update.version,
    notes: releaseNotesForDisplay(update.body),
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
