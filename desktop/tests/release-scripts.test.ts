import { describe, expect, test } from "bun:test";
import {
  createUpdaterBuildConfig,
  matchingSourceVersion,
} from "../scripts/generate-updater-config.mjs";
import {
  buildCumulativeReleaseNotes,
  rewriteUpdaterManifest,
} from "../scripts/prepare-cos-release.mjs";
import {
  createCosClientOptions,
  createUploadParameters,
  retryableUploadError,
  runConcurrent,
} from "../scripts/publish-cos-release.mjs";
import { cleanupKeys } from "../scripts/reset-cos-release.mjs";

const bucket = "smartlink-release-1250000000";
const region = "ap-guangzhou";
const releaseTag = "v1.2.3";
const releaseHistory = [
  { tagName: "v1.2.3", body: "Published release notes" },
  { tagName: "v1.2.2", body: "Previous release notes" },
];

describe("createUpdaterBuildConfig", () => {
  test("requires the release tag to match source and writes the COS endpoint", () => {
    expect(createUpdaterBuildConfig("1.2.3", {
      RELEASE_TAG: releaseTag,
      COS_BUCKET: bucket,
      COS_REGION: region,
    })).toEqual({
      plugins: {
        updater: {
          endpoints: [
            `https://${bucket}.cos.${region}.myqcloud.com/smartlink/stable/latest.json`,
          ],
        },
      },
    });
  });

  test("rejects a release tag that does not match the source version", () => {
    expect(() => createUpdaterBuildConfig("1.2.4", {
      RELEASE_TAG: releaseTag,
      COS_BUCKET: bucket,
      COS_REGION: region,
    })).toThrow("does not match source version");
  });

  test("rejects a bucket name without the Tencent Cloud APPID suffix", () => {
    expect(() => createUpdaterBuildConfig("1.2.3", {
      RELEASE_TAG: releaseTag,
      COS_BUCKET: "smartlink-release",
      COS_REGION: region,
    })).toThrow("including APPID");
  });
});

describe("matchingSourceVersion", () => {
  test("accepts one version shared by all desktop manifests", () => {
    expect(matchingSourceVersion("0.1.0", "0.1.0", "0.1.0")).toBe("0.1.0");
  });

  test("rejects drift between desktop manifests", () => {
    expect(() => matchingSourceVersion("0.1.0", "0.0.1", "0.1.0"))
      .toThrow("Desktop source versions do not match");
  });
});

describe("rewriteUpdaterManifest", () => {
  test("requires every supported desktop target and rewrites artifact URLs", () => {
    const platforms = Object.fromEntries([
      "windows-x86_64-nsis",
      "darwin-x86_64-app",
      "darwin-aarch64-app",
    ].map((platform) => [
      platform,
      {
        signature: `${platform}-signature`,
        url: `https://github.com/example/releases/download/v1.2.3/${platform}.zip`,
      },
    ]));
    const assets = new Set(
      Object.keys(platforms).flatMap((platform) => [
        `${platform}.zip`,
        `${platform}.zip.sig`,
      ]),
    );

    const result = rewriteUpdaterManifest(
      { version: "1.2.3", notes: "Release notes", platforms },
      {
        releaseTag,
        bucket,
        region,
        availableAssets: assets,
        releaseHistory,
      },
    );

    expect(result.referencedAssets).toEqual(assets);
    expect(result.manifest.notes).toBe([
      "# TSYD SmartLink v1.2.3",
      "",
      "Published release notes",
      "",
      "# TSYD SmartLink v1.2.2",
      "",
      "Previous release notes",
    ].join("\n"));
    expect(result.manifest.platforms["windows-x86_64-nsis"].url).toBe(
      `https://${bucket}.cos.${region}.myqcloud.com/` +
        "smartlink/releases/v1.2.3/windows-x86_64-nsis.zip",
    );
    expect(result.manifest.platforms["windows-x86_64-nsis"].signature).toBe(
      "windows-x86_64-nsis-signature",
    );
  });

  test("filters Linux entries out of the published updater manifest", () => {
    const platforms = Object.fromEntries([
      "windows-x86_64-nsis",
      "darwin-x86_64-app",
      "darwin-aarch64-app",
      "linux-x86_64-appimage",
      "linux-aarch64-appimage",
    ].map((platform) => [
      platform,
      {
        signature: `${platform}-signature`,
        url: `https://github.com/example/releases/download/v1.2.3/${platform}.zip`,
      },
    ]));
    const assets = new Set(
      Object.keys(platforms).flatMap((platform) => [
        `${platform}.zip`,
        `${platform}.zip.sig`,
      ]),
    );

    const result = rewriteUpdaterManifest(
      { version: "1.2.3", platforms },
      {
        releaseTag,
        bucket,
        region,
        availableAssets: assets,
        releaseHistory,
      },
    );

    expect(Object.keys(result.manifest.platforms)).toEqual([
      "windows-x86_64-nsis",
      "darwin-x86_64-app",
      "darwin-aarch64-app",
    ]);
    expect(result.referencedAssets).toEqual(new Set([
      "windows-x86_64-nsis.zip",
      "windows-x86_64-nsis.zip.sig",
      "darwin-x86_64-app.zip",
      "darwin-x86_64-app.zip.sig",
      "darwin-aarch64-app.zip",
      "darwin-aarch64-app.zip.sig",
    ]));
  });

  test("fails before publishing an incomplete platform manifest", () => {
    expect(() => rewriteUpdaterManifest(
      {
        version: "1.2.3",
        platforms: {
          "windows-x86_64": {
            signature: "signature",
            url: "https://github.com/example/windows.zip",
          },
        },
      },
      {
        releaseTag,
        bucket,
        region,
        availableAssets: new Set(["windows.zip"]),
        releaseHistory,
      },
    )).toThrow("darwin-x86_64");
  });

  test("requires release notes and detached signatures", () => {
    const manifest = {
      version: "1.2.3",
      platforms: {
        "windows-x86_64": {
          signature: "windows-signature",
          url: "https://example.test/windows.exe",
        },
        "darwin-x86_64": {
          signature: "macos-x64-signature",
          url: "https://example.test/macos-x64.tar.gz",
        },
        "darwin-aarch64": {
          signature: "macos-arm64-signature",
          url: "https://example.test/macos-arm64.tar.gz",
        },
      },
    };
    const assets = new Set([
      "windows.exe",
      "macos-x64.tar.gz",
      "macos-arm64.tar.gz",
    ]);

    expect(() => rewriteUpdaterManifest(manifest, {
      releaseTag,
      bucket,
      region,
      availableAssets: assets,
      releaseHistory: [{ tagName: "v1.2.2", body: "Previous release notes" }],
    })).toThrow("v1.2.3");
    expect(() => rewriteUpdaterManifest(manifest, {
      releaseTag,
      bucket,
      region,
      availableAssets: assets,
      releaseHistory,
    })).toThrow("windows.exe.sig");
  });
});

describe("buildCumulativeReleaseNotes", () => {
  test("sorts semantic versions newest first and excludes future releases", () => {
    expect(buildCumulativeReleaseNotes([
      { tagName: "v1.2.2", body: "One point two point two" },
      { tagName: "v1.10.0", body: "Future release" },
      { tagName: "v1.2.3", body: "Current release" },
      { tagName: "v1.2.10", body: "One point two point ten" },
      { tagName: "not-a-desktop-release", body: "Ignored" },
    ], "v1.2.10")).toBe([
      "# TSYD SmartLink v1.2.10",
      "",
      "One point two point ten",
      "",
      "# TSYD SmartLink v1.2.3",
      "",
      "Current release",
      "",
      "# TSYD SmartLink v1.2.2",
      "",
      "One point two point two",
    ].join("\n"));
  });

  test("does not duplicate a release title already present in its body", () => {
    expect(buildCumulativeReleaseNotes([
      {
        tagName: "v0.2.3",
        body: [
          "# TSYD SmartLink v0.2.3",
          "",
          "## 更新公告",
          "",
          "- 显示具体更新内容。",
        ].join("\n"),
      },
    ], "v0.2.3")).toBe([
      "# TSYD SmartLink v0.2.3",
      "",
      "## 更新公告",
      "",
      "- 显示具体更新内容。",
    ].join("\n"));
  });
});

describe("retryableUploadError", () => {
  test("retries the COS slow-network response even when it uses HTTP 400", () => {
    expect(retryableUploadError({
      statusCode: 400,
      code: "RequestTimeout",
      message: "User network is too slow.",
    })).toBe(true);
  });

  test("does not retry permission failures", () => {
    expect(retryableUploadError({
      statusCode: 403,
      code: "AccessDenied",
      message: "Access Denied.",
    })).toBe(false);
  });
});

describe("COS upload configuration", () => {
  test("uses global acceleration without requiring multipart CAM actions", () => {
    expect(createCosClientOptions("secret-id", "secret-key")).toEqual({
      SecretId: "secret-id",
      SecretKey: "secret-key",
      UseAccelerate: true,
      ChunkRetryTimes: 5,
      FileParallelLimit: 1,
    });

    expect(createUploadParameters(
      { Bucket: bucket, Region: region },
      "smartlink/releases/v1.2.3/TSYD-SmartLink_v1.2.3_x64.app.tar.gz",
      "public, max-age=31536000, immutable",
      5_592_924,
    )).toEqual({
      Bucket: bucket,
      Region: region,
      Key: "smartlink/releases/v1.2.3/TSYD-SmartLink_v1.2.3_x64.app.tar.gz",
      ACL: "public-read",
      ContentLength: 5_592_924,
      ContentType: "application/gzip",
      CacheControl: "public, max-age=31536000, immutable",
    });
  });
});

describe("runConcurrent", () => {
  test("processes every item while respecting the worker limit", async () => {
    let active = 0;
    let peakActive = 0;
    const processed: number[] = [];

    await runConcurrent([1, 2, 3, 4, 5], 3, async (item) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await Bun.sleep(5);
      processed.push(item);
      active -= 1;
    });

    expect(peakActive).toBe(3);
    expect(processed.sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("cleanupKeys", () => {
  test("targets the stable manifest and every release updater object", () => {
    expect(cleanupKeys({
      platforms: {
        "windows-x86_64-nsis": {
          url: "https://example.test/v1.2.3/windows.exe",
        },
        "linux-x86_64-appimage": {
          url: "https://example.test/v1.2.3/linux.AppImage",
        },
      },
    }, releaseTag)).toEqual([
      "smartlink/stable/latest.json",
      "smartlink/releases/v1.2.3/windows.exe",
      "smartlink/releases/v1.2.3/windows.exe.sig",
      "smartlink/releases/v1.2.3/linux.AppImage",
      "smartlink/releases/v1.2.3/linux.AppImage.sig",
    ]);
  });
});
