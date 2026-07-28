import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OUTPUT = "src-tauri/tauri.updater.generated.json";
const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_TAG_PATTERN =
  /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]*-\d+$/;
const REGION_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function requiredEnvironment(name, environment) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function createUpdaterBuildConfig(sourceVersion, environment = process.env) {
  const releaseTag = requiredEnvironment("RELEASE_TAG", environment);
  const bucket = requiredEnvironment("COS_BUCKET", environment);
  const region = requiredEnvironment("COS_REGION", environment);
  const versionMatch = RELEASE_TAG_PATTERN.exec(releaseTag);

  if (!versionMatch) {
    throw new Error(`RELEASE_TAG must use the vX.Y.Z format, received: ${releaseTag}`);
  }
  if (versionMatch[1] !== sourceVersion) {
    throw new Error(
      `RELEASE_TAG version ${versionMatch[1]} does not match source version ${sourceVersion}`,
    );
  }
  if (!BUCKET_PATTERN.test(bucket)) {
    throw new Error(
      `COS_BUCKET must be the full bucket name including APPID, received: ${bucket}`,
    );
  }
  if (!REGION_PATTERN.test(region)) {
    throw new Error(`COS_REGION is invalid, received: ${region}`);
  }

  return {
    plugins: {
      updater: {
        endpoints: [
          `https://${bucket}.cos.${region}.myqcloud.com/smartlink/stable/latest.json`,
        ],
      },
    },
  };
}

export function matchingSourceVersion(packageVersion, tauriVersion, cargoVersion) {
  const versions = new Set([packageVersion, tauriVersion, cargoVersion]);
  if (versions.size !== 1) {
    throw new Error(
      `Desktop source versions do not match: package.json=${packageVersion}, ` +
        `tauri.conf.json=${tauriVersion}, Cargo.toml=${cargoVersion}`,
    );
  }
  return packageVersion;
}

async function readSourceVersion() {
  const packageJson = JSON.parse(
    await readFile(path.join(DESKTOP_ROOT, "package.json"), "utf8"),
  );
  const tauriConfig = JSON.parse(
    await readFile(path.join(DESKTOP_ROOT, "src-tauri", "tauri.conf.json"), "utf8"),
  );
  const cargoToml = await readFile(
    path.join(DESKTOP_ROOT, "src-tauri", "Cargo.toml"),
    "utf8",
  );
  const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1];
  if (!packageJson.version || !tauriConfig.version || !cargoVersion) {
    throw new Error("Unable to read every desktop source version");
  }
  return matchingSourceVersion(
    packageJson.version,
    tauriConfig.version,
    cargoVersion,
  );
}

async function main() {
  const outputPath = path.resolve(process.env.UPDATER_CONFIG_OUTPUT || DEFAULT_OUTPUT);
  const config = createUpdaterBuildConfig(await readSourceVersion());
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  console.log(`Generated updater build config: ${outputPath}`);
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
