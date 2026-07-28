import { describe, expect, test } from "bun:test";
import {
  createUpdaterBuildConfig,
  matchingSourceVersion,
} from "../scripts/generate-updater-config.mjs";
import { rewriteUpdaterManifest } from "../scripts/prepare-cos-release.mjs";
import { retryableUploadError } from "../scripts/publish-cos-release.mjs";

const bucket = "smartlink-release-1250000000";
const region = "ap-guangzhou";
const releaseTag = "v1.2.3";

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
      Object.keys(platforms).map((platform) => `${platform}.zip`),
    );

    const result = rewriteUpdaterManifest(
      { version: "1.2.3", notes: "Release notes", platforms },
      { releaseTag, bucket, region, availableAssets: assets },
    );

    expect(result.referencedAssets).toEqual(assets);
    expect(result.manifest.platforms["windows-x86_64-nsis"].url).toBe(
      `https://${bucket}.cos.${region}.myqcloud.com/` +
        "smartlink/releases/v1.2.3/windows-x86_64-nsis.zip",
    );
    expect(result.manifest.platforms["windows-x86_64-nsis"].signature).toBe(
      "windows-x86_64-nsis-signature",
    );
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
      },
    )).toThrow("darwin-x86_64");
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
