import { describe, expect, test } from "bun:test";
import { releaseNotesForDisplay } from "../src/lib/release-notes";

describe("releaseNotesForDisplay", () => {
  test("filters cumulative notes in either language selected by NSH", () => {
    for (const localized of ["中文", "English"]) {
      const notes = ["0.2.4", "0.2.3", "0.2.2"].map(version => [
        `# TSYD SmartLink v${version}`,
        localized === "中文" ? "## 更新公告" : "## Release notes",
        `- ${localized} ${version}`,
        localized === "中文" ? "## 完整变更" : "## Full Changelog",
        "https://example.test/changelog",
      ].join("\n")).join("\n\n");
      const visible = releaseNotesForDisplay(notes, "0.2.2")!;
      expect(visible).toContain("## v0.2.4");
      expect(visible).toContain("## v0.2.3");
      expect(visible).toContain(`${localized} 0.2.3`);
      expect(visible).not.toContain("0.2.2");
      expect(visible).not.toContain("https://");
    }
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
