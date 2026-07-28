import { describe, expect, test } from "bun:test";
import { createUpdaterBuildConfig } from "../scripts/generate-updater-config.mjs";
import { rewriteUpdaterManifest } from "../scripts/prepare-cos-release.mjs";

const bucket = "smartlink-release-1250000000";
const region = "ap-guangzhou";
const releaseTag = "v1.2.3";

describe("createUpdaterBuildConfig", () => {
  test("uses the release tag as the app version and the COS default domain as endpoint", () => {
    expect(createUpdaterBuildConfig({
      RELEASE_TAG: releaseTag,
      COS_BUCKET: bucket,
      COS_REGION: region,
    })).toEqual({
      version: "1.2.3",
      plugins: {
        updater: {
          endpoints: [
            `https://${bucket}.cos.${region}.myqcloud.com/smartlink/stable/latest.json`,
          ],
        },
      },
    });
  });

  test("rejects a bucket name without the Tencent Cloud APPID suffix", () => {
    expect(() => createUpdaterBuildConfig({
      RELEASE_TAG: releaseTag,
      COS_BUCKET: "smartlink-release",
      COS_REGION: region,
    })).toThrow("including APPID");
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
