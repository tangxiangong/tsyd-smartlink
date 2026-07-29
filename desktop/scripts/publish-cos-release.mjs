import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import COS from "cos-nodejs-sdk-v5";

const MAX_UPLOAD_ATTEMPTS = 4;
const MAX_CONCURRENT_UPLOADS = 1;
const MULTIPART_CHUNK_SIZE = 1024 * 1024;
const MULTIPART_CHUNK_CONCURRENCY = 2;

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function contentType(filename) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".json") return "application/json; charset=utf-8";
  if (extension === ".zip") return "application/zip";
  if (extension === ".gz") return "application/gzip";
  if (extension === ".exe") return "application/vnd.microsoft.portable-executable";
  return "application/octet-stream";
}

function advancedUpload(cos, parameters) {
  return new Promise((resolve, reject) => {
    cos.uploadFile(parameters, (error, data) => {
      if (error) reject(error);
      else resolve(data);
    });
  });
}

export function createCosClientOptions(secretId, secretKey, useAccelerate = true) {
  return {
    SecretId: secretId,
    SecretKey: secretKey,
    UseAccelerate: useAccelerate,
    ChunkRetryTimes: 5,
    FileParallelLimit: MAX_CONCURRENT_UPLOADS,
    ChunkParallelLimit: MULTIPART_CHUNK_CONCURRENCY,
    ChunkSize: MULTIPART_CHUNK_SIZE,
    SliceSize: MULTIPART_CHUNK_SIZE,
  };
}

export function createUploadParameters(common, filePath, key, cacheControl) {
  return {
    ...common,
    Key: key,
    ACL: "public-read",
    FilePath: filePath,
    SliceSize: MULTIPART_CHUNK_SIZE,
    ContentType: contentType(filePath),
    CacheControl: cacheControl,
  };
}

export function retryableUploadError(error) {
  const statusCode = Number(error?.statusCode ?? error?.status);
  const code = String(error?.code ?? error?.Code ?? "");
  const message = errorMessage(error);
  return (
    !statusCode ||
    statusCode === 408 ||
    statusCode === 429 ||
    statusCode >= 500 ||
    code === "RequestTimeout" ||
    code === "SlowDown" ||
    /user network is too slow|socket hang up|timed? ?out|econnreset|epipe/i.test(message)
  );
}

export function regionalFallbackError(error) {
  const statusCode = Number(error?.statusCode ?? error?.status);
  const code = String(error?.code ?? error?.Code ?? "");
  return (
    retryableUploadError(error) ||
    (statusCode === 403 &&
      (code === "AccessDenied" || /access denied/i.test(errorMessage(error))))
  );
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function uploadFile(clients, common, filePath, key, cacheControl) {
  const metadata = await stat(filePath);
  for (let clientIndex = 0; clientIndex < clients.length; clientIndex += 1) {
    const { client, label } = clients[clientIndex];
    let lastError;
    for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
      try {
        await advancedUpload(
          client,
          createUploadParameters(common, filePath, key, cacheControl),
        );
        console.log(`Uploaded ${key} via ${label} (${metadata.size} bytes)`);
        return;
      } catch (error) {
        lastError = error;
        if (attempt === MAX_UPLOAD_ATTEMPTS || !retryableUploadError(error)) {
          break;
        }
        const delayMs = attempt * 5_000;
        console.warn(
          `Upload attempt ${attempt}/${MAX_UPLOAD_ATTEMPTS} failed for ${key} ` +
            `via ${label}: ${errorMessage(error)}; retrying in ${delayMs / 1_000}s`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    const hasFallback = clientIndex + 1 < clients.length;
    if (hasFallback && regionalFallbackError(lastError)) {
      console.warn(
        `Upload via ${label} failed for ${key}: ${errorMessage(lastError)}; ` +
          `falling back to ${clients[clientIndex + 1].label}`,
      );
      continue;
    }
    throw lastError;
  }
}

async function assertPubliclyReadable(url) {
  let lastStatus = 0;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { method: "HEAD" });
      lastStatus = response.status;
      if (response.ok) return;
    } catch {
      lastStatus = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
  }
  throw new Error(`Uploaded object is not publicly readable (${lastStatus}): ${url}`);
}

async function isPubliclyReadable(url) {
  try {
    const response = await fetch(url, { method: "HEAD" });
    return response.ok;
  } catch {
    return false;
  }
}

export async function runConcurrent(items, concurrency, operation) {
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const item = items[nextIndex];
        nextIndex += 1;
        await operation(item);
      }
    }),
  );
}

async function main() {
  const secretId = requiredEnvironment("COS_SECRET_ID");
  const secretKey = requiredEnvironment("COS_SECRET_KEY");
  const bucket = requiredEnvironment("COS_BUCKET");
  const region = requiredEnvironment("COS_REGION");
  const releaseTag = requiredEnvironment("RELEASE_TAG");
  const releaseDirectory = path.resolve(process.env.COS_RELEASE_DIR || "cos-release");
  const versionDirectory = path.join(releaseDirectory, "releases", releaseTag);
  const latestPath = path.join(releaseDirectory, "stable", "latest.json");
  const baseUrl = `https://${bucket}.cos.${region}.myqcloud.com`;
  const common = { Bucket: bucket, Region: region };
  const clients = [
    {
      label: "global acceleration",
      client: new COS(createCosClientOptions(secretId, secretKey)),
    },
    {
      label: "Guangzhou regional endpoint",
      client: new COS(createCosClientOptions(secretId, secretKey, false)),
    },
  ];

  const assetNames = await readdir(versionDirectory);
  if (assetNames.length === 0) throw new Error("No updater artifacts to publish");
  const assets = await Promise.all(
    assetNames.map(async (assetName) => ({
      assetName,
      size: (await stat(path.join(versionDirectory, assetName))).size,
    })),
  );
  assets.sort((left, right) => right.size - left.size);

  await runConcurrent(assets, MAX_CONCURRENT_UPLOADS, async ({ assetName }) => {
    const key = `smartlink/releases/${releaseTag}/${assetName}`;
    const publicUrl = `${baseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
    if (await isPubliclyReadable(publicUrl)) {
      console.log(`Already published ${key}; skipping`);
      return;
    }
    await uploadFile(
      clients,
      common,
      path.join(versionDirectory, assetName),
      key,
      "public, max-age=31536000, immutable",
    );
    await assertPubliclyReadable(publicUrl);
  });

  JSON.parse(await readFile(latestPath, "utf8"));
  const latestKey = "smartlink/stable/latest.json";
  await uploadFile(clients, common, latestPath, latestKey, "no-cache, max-age=60");
  await assertPubliclyReadable(`${baseUrl}/${latestKey}`);
  console.log(`Published updater manifest: ${baseUrl}/${latestKey}`);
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
