import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OUTPUT = "src-tauri/tauri.updater.generated.json";
const RELEASE_TAG_PATTERN =
  /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9-]*-\d+$/;
const REGION_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function requiredEnvironment(name, environment) {
  const value = environment[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function createUpdaterBuildConfig(environment = process.env) {
  const releaseTag = requiredEnvironment("RELEASE_TAG", environment);
  const bucket = requiredEnvironment("COS_BUCKET", environment);
  const region = requiredEnvironment("COS_REGION", environment);
  const versionMatch = RELEASE_TAG_PATTERN.exec(releaseTag);

  if (!versionMatch) {
    throw new Error(`RELEASE_TAG must use the vX.Y.Z format, received: ${releaseTag}`);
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
    version: versionMatch[1],
    plugins: {
      updater: {
        endpoints: [
          `https://${bucket}.cos.${region}.myqcloud.com/smartlink/stable/latest.json`,
        ],
      },
    },
  };
}

async function main() {
  const outputPath = path.resolve(process.env.UPDATER_CONFIG_OUTPUT || DEFAULT_OUTPUT);
  const config = createUpdaterBuildConfig();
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
