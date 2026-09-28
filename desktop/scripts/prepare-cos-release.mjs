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
const SEMANTIC_VERSION_PATTERN =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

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

function parseSemanticVersion(version) {
  const match = SEMANTIC_VERSION_PATTERN.exec(version);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split(".") ?? null,
  };
}

function comparePrereleaseIdentifiers(left, right) {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareSemanticVersions(left, right) {
  const parsedLeft = parseSemanticVersion(left);
  const parsedRight = parseSemanticVersion(right);
  if (!parsedLeft || !parsedRight) return null;
  for (let index = 0; index < parsedLeft.core.length; index += 1) {
    const difference = parsedLeft.core[index] - parsedRight.core[index];
    if (difference !== 0) return difference;
  }
  if (!parsedLeft.prerelease && !parsedRight.prerelease) return 0;
  if (!parsedLeft.prerelease) return 1;
  if (!parsedRight.prerelease) return -1;
  const length = Math.max(parsedLeft.prerelease.length, parsedRight.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = parsedLeft.prerelease[index];
    const rightIdentifier = parsedRight.prerelease[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;
    const difference = comparePrereleaseIdentifiers(leftIdentifier, rightIdentifier);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Only published desktop versions are included. Every included version must
 * have reviewed source text in both languages; never publish a partial catalog. */
export async function loadLocalizedReleaseHistory(
  releaseHistory,
  releaseTag,
  notesDirectory = fileURLToPath(new URL("../release-notes/", import.meta.url)),
) {
  if (!Array.isArray(releaseHistory)) throw new Error("GitHub release history must be an array");
  const latest = RELEASE_TAG_PATTERN.exec(releaseTag)?.[1];
  if (!latest) throw new Error(`Invalid desktop release tag: ${releaseTag}`);
  const published = releaseHistory.filter((release) => {
    const version = RELEASE_TAG_PATTERN.exec(release?.tagName ?? "")?.[1];
    return version && !parseSemanticVersion(version).prerelease &&
      !release.draft && !release.prerelease && compareSemanticVersions(version, latest) <= 0;
  });
  if (!published.some((release) => release.tagName === releaseTag)) {
    throw new Error(`GitHub Release ${releaseTag} must exist`);
  }
  return Promise.all(published.map(async (release) => {
    const sections = await Promise.all(["zh-CN", "en"].map(async (locale) => {
      const filename = path.join(notesDirectory, release.tagName, `${locale}.md`);
      const notes = (await readFile(filename, "utf8")).trim();
      if (!notes || /<!--\s*\/?locale\b/.test(notes)) {
        throw new Error(`Invalid or empty ${locale} release notes for ${release.tagName}`);
      }
      return `<!-- locale:${locale} -->\n${notes}\n<!-- /locale -->`;
    }));
    return { ...release, body: sections.join("\n\n") };
  }));
}

export function buildCumulativeReleaseNotes(releaseHistory, releaseTag) {
  if (!Array.isArray(releaseHistory)) {
    throw new Error("GitHub release history must be an array");
  }
  const versionMatch = RELEASE_TAG_PATTERN.exec(releaseTag);
  if (!versionMatch) {
    throw new Error(`RELEASE_TAG must use the vX.Y.Z format, received: ${releaseTag}`);
  }
  const latestVersion = versionMatch[1];
  const releases = releaseHistory
    .map((release) => {
      const tagMatch = RELEASE_TAG_PATTERN.exec(release?.tagName ?? "");
      let notes = typeof release?.body === "string" ? release.body.trim() : "";
      if (tagMatch && notes) {
        const [firstLine, ...remainingLines] = notes.split(/\r?\n/);
        const titleMatch = /^#\s+TSYD SmartLink(?: Desktop)?\s+v(.+?)\s*$/i.exec(firstLine);
        if (titleMatch?.[1] === tagMatch[1]) {
          notes = remainingLines.join("\n").trim();
        }
      }
      return tagMatch && notes
        ? { tagName: release.tagName, version: tagMatch[1], notes }
        : null;
    })
    .filter((release) => release !== null)
    .filter((release) => {
      const comparison = compareSemanticVersions(release.version, latestVersion);
      return comparison !== null && comparison <= 0;
    })
    .sort((left, right) => compareSemanticVersions(right.version, left.version) ?? 0);

  if (!releases.some((release) => release.version === latestVersion)) {
    throw new Error(`GitHub Release ${releaseTag} must exist and have non-empty notes`);
  }
  return releases
    .map((release) => `# TSYD SmartLink ${release.tagName}\n\n${release.notes}`)
    .join("\n\n");
}

export function rewriteUpdaterManifest(manifest, options) {
  const { releaseTag, bucket, region, availableAssets, releaseHistory } = options;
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
  const notes = buildCumulativeReleaseNotes(releaseHistory, releaseTag);

  const requiredPlatformPrefixes = [...REQUIRED_PLATFORM_PREFIXES];
  if (compareSemanticVersions(manifest.version, "0.5.3") >= 0) {
    requiredPlatformPrefixes.push("windows-aarch64");
  }
  const platformKeys = Object.keys(manifest.platforms);
  for (const prefix of requiredPlatformPrefixes) {
    if (!platformKeys.some((key) => matchesPlatform(key, prefix))) {
      throw new Error(`latest.json is missing updater entry for ${prefix}`);
    }
  }

  const referencedAssets = new Set();
  const platforms = Object.fromEntries(
    Object.entries(manifest.platforms)
      .filter(([platform]) =>
        requiredPlatformPrefixes.some((prefix) => matchesPlatform(platform, prefix)))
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
  const releaseHistory = await loadLocalizedReleaseHistory(JSON.parse(await readFile(
    path.join(inputDirectory, "release-history.json"),
    "utf8",
  )), releaseTag);
  const { manifest, referencedAssets } = rewriteUpdaterManifest(latest, {
    releaseTag,
    bucket,
    region,
    availableAssets: new Set(assetNames),
    releaseHistory,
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
