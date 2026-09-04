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
  test("switches a cached bilingual history without mixing languages or losing version filtering", async () => {
    const notes = ["0.2.4", "0.2.3", "0.2.2"].map((version) => [
      `# TSYD SmartLink v${version}`,
      "<!-- locale:zh-CN -->",
      "## 更新公告",
      `- 中文 ${version}`,
      "## 完整变更",
      "https://example.test/zh",
      "<!-- /locale -->",
      "<!-- locale:en -->",
      "## Release notes",
      `- English ${version}`,
      "## Full Changelog",
      "https://example.test/en",
      "<!-- /locale -->",
    ].join("\n")).join("\n\n");
    let requests = 0;
    const result = await checkForUpdates("0.2.2", {
      check: async () => null,
      latestReleaseInfo: async () => {
        requests++;
        return { version: "0.2.4", notes, publishedAt: null };
      },
    });
    expect(result.notes).toBe(notes);
    for (const locale of ["en", "zh-CN", "en"] as const) {
      const visible = releaseNotesForDisplay(result.notes, result.currentVersion, locale)!;
      expect(visible).toContain("## v0.2.4");
      expect(visible).toContain("## v0.2.3");
      expect(visible).not.toContain("0.2.2");
      expect(visible).toContain(locale === "en" ? "English" : "中文");
      expect(visible).not.toContain(locale === "en" ? "中文" : "English");
      expect(visible).not.toContain("<!--");
      expect(visible).not.toContain("https://");
    }
    const latest = releaseNotesForDisplay(result.notes, "0.2.4", "en")!;
    expect(latest).toContain("English 0.2.4");
    expect(latest).not.toContain("## v");
    expect(latest).not.toContain("0.2.3");
    expect(requests).toBe(1);
  });
  test("shows every skipped release newer than the installed version", () => {
    expect(releaseNotesForDisplay([
      "# TSYD SmartLink v0.5.0",
      "",
      "## 新增功能",
      "- 增加五代功能。",
      "",
      "# TSYD SmartLink v0.4.0",
      "",
      "## 问题修复",
      "- 修复四代问题。",
      "",
      "# TSYD SmartLink v0.3.0",
      "",
      "## 优化改进",
      "- 优化三代体验。",
      "",
      "# TSYD SmartLink v0.2.0",
      "",
      "- 当前版本内容。",
    ].join("\n"), "0.2.0")).toBe([
      "## v0.5.0",
      "",
      "## 新增功能",
      "- 增加五代功能。",
      "",
      "## v0.4.0",
      "",
      "## 问题修复",
      "- 修复四代问题。",
      "",
      "## v0.3.0",
      "",
      "## 优化改进",
      "- 优化三代体验。",
    ].join("\n"));
  });

  test("shows only the current release when no newer release exists", () => {
    expect(releaseNotesForDisplay([
      "# TSYD SmartLink v0.5.0",
      "",
      "- 最新版本内容。",
      "",
      "# TSYD SmartLink v0.4.0",
      "",
      "- 旧版本内容。",
    ].join("\n"), "0.5.0")).toBe([
      "- 最新版本内容。",
    ].join("\n"));
  });

  test("keeps current release details when the manifest repeats its version heading", () => {
    expect(releaseNotesForDisplay([
      "# TSYD SmartLink v0.2.3",
      "",
      "# TSYD SmartLink v0.2.3",
      "",
      "## 更新公告",
      "",
      "- 修复更新说明正文缺失的问题。",
      "",
      "## 完整变更",
      "",
      "https://github.com/example/compare/v0.2.2...v0.2.3",
    ].join("\n"), "0.2.3")).toBe([
      "- 修复更新说明正文缺失的问题。",
    ].join("\n"));
  });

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

  test("removes a complete changelog without swallowing the next release", () => {
    expect(releaseNotesForDisplay([
      "# TSYD SmartLink v0.5.0",
      "",
      "- 最新版本内容。",
      "",
      "## 完整变更",
      "https://github.com/example/compare/v0.4.0...v0.5.0",
      "",
      "# TSYD SmartLink v0.4.0",
      "",
      "- 中间版本内容。",
    ].join("\n"), "0.3.0")).toBe([
      "## v0.5.0",
      "",
      "- 最新版本内容。",
      "",
      "## v0.4.0",
      "",
      "- 中间版本内容。",
    ].join("\n"));
  });
});
