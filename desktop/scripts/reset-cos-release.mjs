import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import COS from "cos-nodejs-sdk-v5";

const RELEASE_TAG_PATTERN =
  /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function requiredEnvironment(name, environment = process.env) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function assetName(url) {
  const parsed = new URL(url);
  const basename = path.posix.basename(parsed.pathname);
  if (!basename) throw new Error(`Updater URL has no asset filename: ${url}`);
  return decodeURIComponent(basename);
}

export function cleanupKeys(manifest, releaseTag) {
  if (!RELEASE_TAG_PATTERN.test(releaseTag)) {
    throw new Error(`RELEASE_TAG must use the vX.Y.Z format, received: ${releaseTag}`);
  }
  if (!manifest.platforms || typeof manifest.platforms !== "object") {
    throw new Error("latest.json does not contain a platforms object");
  }

  const keys = new Set(["smartlink/stable/latest.json"]);
  for (const entry of Object.values(manifest.platforms)) {
    if (!entry || typeof entry !== "object" || typeof entry.url !== "string") {
      throw new Error("latest.json contains an invalid updater entry");
    }
    const updaterAssetName = assetName(entry.url);
    keys.add(`smartlink/releases/${releaseTag}/${updaterAssetName}`);
    keys.add(`smartlink/releases/${releaseTag}/${updaterAssetName}.sig`);
  }
  return [...keys];
}

function deleteObject(cos, parameters) {
  return new Promise((resolve, reject) => {
    cos.deleteObject(parameters, (error, data) => {
      if (error) reject(error);
      else resolve(data);
    });
  });
}

async function main() {
  const secretId = requiredEnvironment("COS_SECRET_ID");
  const secretKey = requiredEnvironment("COS_SECRET_KEY");
  const bucket = requiredEnvironment("COS_BUCKET");
  const region = requiredEnvironment("COS_REGION");
  const releaseTag = requiredEnvironment("RELEASE_TAG");
  const releaseAssetsDirectory = path.resolve(
    process.env.RELEASE_ASSETS_DIR || "release-assets",
  );
  const manifest = JSON.parse(
    await readFile(path.join(releaseAssetsDirectory, "latest.json"), "utf8"),
  );
  const cos = new COS({ SecretId: secretId, SecretKey: secretKey });

  for (const key of cleanupKeys(manifest, releaseTag)) {
    await deleteObject(cos, { Bucket: bucket, Region: region, Key: key });
    console.log(`Deleted ${key}`);
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
