import { describe, expect, test } from "bun:test";
import {
  checkForUpdates,
  initialDownloadProgress,
  releaseNotesForDisplay,
  reduceDownloadProgress,
} from "../src/lib/update-check";

describe("reduceDownloadProgress", () => {
  test("tracks a download with a known content length", () => {
    const started = reduceDownloadProgress(initialDownloadProgress, {
      event: "Started",
      data: { contentLength: 1_000 },
    });
    const progressing = reduceDownloadProgress(started, {
      event: "Progress",
      data: { chunkLength: 250 },
    });
    const finished = reduceDownloadProgress(progressing, { event: "Finished" });

    expect(progressing).toEqual({
      downloadedBytes: 250,
      totalBytes: 1_000,
      percent: 25,
      finished: false,
    });
    expect(finished).toEqual({
      downloadedBytes: 1_000,
      totalBytes: 1_000,
      percent: 100,
      finished: true,
    });
  });

  test("keeps progress indeterminate when the server omits content length", () => {
    const started = reduceDownloadProgress(initialDownloadProgress, {
      event: "Started",
      data: {},
    });
    const progressing = reduceDownloadProgress(started, {
      event: "Progress",
      data: { chunkLength: 512 },
    });

    expect(progressing.percent).toBeNull();
    expect(progressing.downloadedBytes).toBe(512);
  });
});

describe("checkForUpdates", () => {
  test("loads the latest release notes when the installed version is current", async () => {
    const result = await checkForUpdates("0.1.0", {
      check: async () => null,
      latestReleaseInfo: async () => ({
        version: "0.1.0",
        notes: "Latest release notes",
        publishedAt: "2026-07-29T03:06:30Z",
      }),
    });

    expect(result).toEqual({
      currentVersion: "0.1.0",
      latestVersion: "0.1.0",
      notes: "Latest release notes",
      publishedAt: "2026-07-29T03:06:30Z",
      update: null,
      updateAvailable: false,
    });
  });
});

describe("releaseNotesForDisplay", () => {
  test("removes the complete changelog section from Chinese release notes", () => {
    expect(releaseNotesForDisplay([
      "TSYD SmartLink Desktop 0.1.0 首个正式发布版本。",
      "",
      "## 主要功能",
      "- 支持设备连接。",
      "",
      "## 完整变更",
      "https://github.com/example/commits/v0.1.0",
    ].join("\n"))).toBe([
      "TSYD SmartLink Desktop 0.1.0 首个正式发布版本。",
      "",
      "## 主要功能",
      "- 支持设备连接。",
    ].join("\n"));
  });

  test("removes only the full changelog section when another section follows", () => {
    expect(releaseNotesForDisplay([
      "## Full Changelog",
      "https://github.com/example/compare/v0.1.0",
      "",
      "## Support",
      "Contact support@example.com",
    ].join("\n"))).toBe([
      "## Support",
      "Contact support@example.com",
    ].join("\n"));
  });
});
