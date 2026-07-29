import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_PLATFORM_PREFIXES = [
  "windows-x86_64",
  "darwin-x86_64",
  "darwin-aarch64",
];
const RELEASE_TAG_PATTERN =
  /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

function requiredEnvironment(name, environment) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function matchesPlatform(platformKey, prefix) {
  return platformKey === prefix || platformKey.startsWith(`${prefix}-`);
}

function updateAssetName(url) {
  const parsed = new URL(url);
  const basename = path.posix.basename(parsed.pathname);
  if (!basename) throw new Error(`Updater URL has no asset filename: ${url}`);
  return decodeURIComponent(basename);
}

export function rewriteUpdaterManifest(manifest, options) {
  const { releaseTag, bucket, region, availableAssets, releaseNotes } = options;
  const versionMatch = RELEASE_TAG_PATTERN.exec(releaseTag);
  if (!versionMatch) {
    throw new Error(`RELEASE_TAG must use the vX.Y.Z format, received: ${releaseTag}`);
  }
  if (manifest.version !== versionMatch[1]) {
    throw new Error(
      `latest.json version ${manifest.version ?? "<missing>"} does not match ${releaseTag}`,
    );
  }
  if (!manifest.platforms || typeof manifest.platforms !== "object") {
    throw new Error("latest.json does not contain a platforms object");
  }
  const notes = releaseNotes?.trim();
  if (!notes) {
    throw new Error("GitHub Release notes must not be empty");
  }

  const platformKeys = Object.keys(manifest.platforms);
  for (const prefix of REQUIRED_PLATFORM_PREFIXES) {
    if (!platformKeys.some((key) => matchesPlatform(key, prefix))) {
      throw new Error(`latest.json is missing updater entry for ${prefix}`);
    }
  }

  const referencedAssets = new Set();
  const platforms = Object.fromEntries(
    Object.entries(manifest.platforms)
      .filter(([platform]) =>
        REQUIRED_PLATFORM_PREFIXES.some((prefix) => matchesPlatform(platform, prefix)))
      .map(([platform, entry]) => {
        if (!entry || typeof entry !== "object" || typeof entry.url !== "string") {
          throw new Error(`latest.json has an invalid updater entry for ${platform}`);
        }
        const assetName = updateAssetName(entry.url);
        if (!availableAssets.has(assetName)) {
          throw new Error(`Referenced updater asset is missing: ${assetName}`);
        }
        const signatureAssetName = `${assetName}.sig`;
        if (!availableAssets.has(signatureAssetName)) {
          throw new Error(`Updater signature asset is missing: ${signatureAssetName}`);
        }
        referencedAssets.add(assetName);
        referencedAssets.add(signatureAssetName);
        const encodedAssetName = encodeURIComponent(assetName);
        return [
          platform,
          {
            ...entry,
            url:
              `https://${bucket}.cos.${region}.myqcloud.com/` +
              `smartlink/releases/${releaseTag}/${encodedAssetName}`,
          },
        ];
      }),
  );

  return {
    manifest: { ...manifest, notes, platforms },
    referencedAssets,
  };
}

async function main() {
  const releaseTag = requiredEnvironment("RELEASE_TAG", process.env);
  const bucket = requiredEnvironment("COS_BUCKET", process.env);
  const region = requiredEnvironment("COS_REGION", process.env);
  const inputDirectory = path.resolve(process.env.RELEASE_ASSETS_DIR || "release-assets");
  const outputDirectory = path.resolve(process.env.COS_RELEASE_DIR || "cos-release");
  const assetNames = await readdir(inputDirectory);
  const latestPath = path.join(inputDirectory, "latest.json");
  const latest = JSON.parse(await readFile(latestPath, "utf8"));
  const releaseNotes = await readFile(
    path.join(inputDirectory, "release-notes.md"),
    "utf8",
  );
  const { manifest, referencedAssets } = rewriteUpdaterManifest(latest, {
    releaseTag,
    bucket,
    region,
    availableAssets: new Set(assetNames),
    releaseNotes,
  });

  const versionDirectory = path.join(outputDirectory, "releases", releaseTag);
  const stableDirectory = path.join(outputDirectory, "stable");
  await mkdir(versionDirectory, { recursive: true });
  await mkdir(stableDirectory, { recursive: true });

  for (const assetName of referencedAssets) {
    await copyFile(
      path.join(inputDirectory, assetName),
      path.join(versionDirectory, assetName),
    );
  }
  await writeFile(
    path.join(stableDirectory, "latest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );

  console.log(
    `Prepared ${referencedAssets.size} updater artifacts and stable/latest.json`,
  );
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
