import { createReadStream } from "node:fs";
import COS from "cos-nodejs-sdk-v5";
import {
  readProject, releaseLocation, releaseVersion, requireEnv, signedManifest, verifyRelease,
} from "./release";
import { prepareTauriUpdate, tauriUpdateEndpoint, tauriUpgradeTag } from "./tauri-upgrade";

const tag = requireEnv("SMARTLINK_RELEASE_TAG");
const config = await readProject();
const version = releaseVersion(tag);
const publicKey = requireEnv("SMARTLINK_UPDATE_PUBLIC_KEY");
const location = releaseLocation(tag);
const directory = process.argv[2] || ".nsh/release/publish";
const release = await verifyRelease(directory, tag, config.id, publicKey, location.versionUrl);
const reset = process.env.SMARTLINK_RESET_EXISTING === "true";
const secretId = requireEnv("COS_SECRET_ID");
const secretKey = requireEnv("COS_SECRET_KEY");
const cos = new COS({ SecretId: secretId, SecretKey: secretKey, UseAccelerate: true });
const bucket = { Bucket: location.bucket, Region: location.region };
const immutable = "public, max-age=31536000, immutable";
const stable = "no-cache, max-age=0";
const tauriManifestKey = tauriUpdateEndpoint.pathname.slice(1);

function urlFor(key: string) {
  if (key === tauriManifestKey) return tauriUpdateEndpoint;
  return new URL("/" + key.split("/").map(encodeURIComponent).join("/"), location.updater);
}

function readPublic(key: string, method: "GET" | "HEAD") {
  return fetch(urlFor(key), {
    method,
    headers: { "Cache-Control": "no-cache" },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
}

async function upload(key: string, parameters: Omit<COS.PutObjectParams, "Bucket" | "Region" | "Key">) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    // COS 流失败后必须重新打开文件，从头传输本次请求。
    const body = typeof parameters.Body === "string" ? createReadStream(parameters.Body) : parameters.Body;
    try {
      await cos.putObject({ ...parameters, ...bucket, Key: key, Body: body, ACL: "public-read" });
      return;
    } catch (error) {
      const status = statusOf(error);
      if (attempt === 4 || (status !== 0 && status !== 408 && status !== 429 && status < 500)) {
        throw new Error(`上传 COS 制品失败 ${key}（状态 ${status}）`);
      }
    } finally {
      if (body && "destroy" in body) body.destroy();
    }
    await Bun.sleep(attempt * 5_000);
  }
}

async function readable(key: string, assert: (response: Response) => boolean | Promise<boolean>, method: "GET" | "HEAD") {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      if (await assert(await readPublic(key, method))) return;
    } catch {
      // 上传已完成时仍可能遇到公共入口的短暂延迟。
    }
    if (attempt < 4) await Bun.sleep(attempt * 1_000);
  }
  throw new Error(`COS 公共入口校验失败 ${key}`);
}

function statusOf(error: unknown) {
  return Number((error as { statusCode?: number } | null)?.statusCode ?? 0);
}

const signatureKey = location.manifestKey + ".sig";
async function snapshot(key: string): Promise<Buffer | null> {
  try {
    return (await cos.getObject({ ...bucket, Key: key })).Body;
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw new Error(`读取 COS 频道状态失败 ${key}`);
  }
}

// 通过存储桶读取当前对象，避免公网入口缓存旧版本或把缺失的对象报告为权限错误。
const previousManifest = await snapshot(location.manifestKey);
const previousSignature = await snapshot(signatureKey);
let publishNativeStable = true;
if (previousManifest || previousSignature) {
  let published;
  try {
    if (!previousManifest || !previousSignature) throw new Error("稳定频道文件不完整");
    published = signedManifest(publicKey, previousManifest, previousSignature.toString("utf8"));
  } catch (error) {
    if (!reset) throw error;
    // 手动重发可修复半写的发布状态，旧清单上的版本仍参与回退检查。
    published = previousManifest ? JSON.parse(previousManifest.toString("utf8")) : null;
  }
  if (published && published.id !== config.id) {
    throw new Error("稳定发布不能覆盖其他应用的 NSH 更新清单");
  }
  if (published && Bun.semver.order(releaseVersion(`v${published.version}`), version) > 0) {
    if (tag !== tauriUpgradeTag) throw new Error("稳定发布不能覆盖更高版本的 NSH 更新清单");
    // A failed Tauri bridge can still be repaired after NSH has advanced.
    publishNativeStable = false;
  }
  if (published?.version === version) {
    const archiveChanged = Object.entries(release.manifest.platforms).some(([platform, asset]) => {
      const oldAsset = published.platforms?.[platform];
      return oldAsset?.url !== asset.url || oldAsset?.sha256 !== asset.sha256 || oldAsset?.size !== asset.size;
    });
    const notesChanged = Object.entries(release.manifest.localizedNotes).some(([locale, notes]) => {
      const oldNotes = published.localizedNotes?.[locale];
      return oldNotes?.url !== notes.url || oldNotes?.sha256 !== notes.sha256;
    });
    if (archiveChanged || notesChanged) {
      throw new Error("相同版本不能替换归档或更新说明");
    }
  }
}

// Prepare and verify the one-time bridge before changing either stable feed.
const tauriUpdate = tag === tauriUpgradeTag ? await prepareTauriBridge() : null;
async function prepareTauriBridge() {
  if (`${location.bucket}.cos.${location.region}.myqcloud.com` !== tauriUpdateEndpoint.hostname) {
    throw new Error("Tauri 升级必须发布到已安装旧版使用的 COS 存储桶");
  }
  const previous = await snapshot(tauriManifestKey);
  const published = previous ? JSON.parse(previous.toString("utf8")) as { version: string; notes?: unknown } : null;
  const order = published ? Bun.semver.order(releaseVersion(`v${published.version.replace(/^v/, "")}`), version) : -1;
  if (order > 0) throw new Error("Tauri 稳定频道已有更高版本");
  const notes = published && typeof published.notes === "string" ? published.notes : "";
  const earlierRelease = notes.indexOf("\n# TSYD SmartLink v", 1);
  const previousNotes = order < 0 ? notes : earlierRelease < 0 ? "" : notes.slice(earlierRelease);
  return { previous, manifest: await prepareTauriUpdate(version, release.files, location.versionUrl, previousNotes) };
}

async function storedHeaders(key: string) {
  try {
    return (await cos.headObject({ ...bucket, Key: key })).headers ?? {};
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw new Error(`无法读取 COS 制品 ${key}`);
  }
}

function contentType(key: string): string {
  if (key.endsWith(".zip")) return "application/zip";
  if (key.endsWith(".tar.gz")) return "application/gzip";
  if (key.endsWith(".json")) return "application/json; charset=utf-8";
  if (key.endsWith(".md")) return "text/markdown; charset=utf-8";
  return "application/octet-stream";
}

for (const file of release.files) {
  const key = `${location.versionKey}/${file.filename}`;
  const available = (response: Response) => response.ok &&
    response.headers.get("Content-Length") === String(file.size) &&
    response.headers.get("x-cos-meta-sha256") === file.sha256;
  const existing = await storedHeaders(key);
  const unchanged = existing &&
    Number(existing["content-length"]) === file.size &&
    existing["x-cos-meta-sha256"] === file.sha256;
  if (!unchanged || reset) {
    if (existing && !unchanged && !reset) {
      throw new Error(`同一版本的 COS 制品内容冲突 ${file.filename}`);
    }
    await upload(key, {
      Body: file.location,
      ContentLength: file.size,
      ContentType: contentType(key),
      CacheControl: immutable,
      Headers: { "x-cos-meta-sha256": file.sha256 },
    });
  }
  await readable(key, available, "HEAD");
  console.log(`COS 制品校验通过 ${file.filename}`);
}

async function uploadStable(key: string, bytes: Buffer, contentType: string) {
  await upload(key, {
    Body: bytes,
    ContentLength: bytes.length,
    ContentType: contentType,
    CacheControl: stable,
  });
  await readable(key, async (response) => response.ok &&
    Buffer.from(await response.arrayBuffer()).equals(bytes), "GET");
}

const manifestType = "application/json; charset=utf-8";
const signatureType = "application/octet-stream";

async function restoreStable(key: string, bytes: Buffer | null, contentType: string) {
  if (bytes) await uploadStable(key, bytes, contentType);
  else await cos.deleteObject({ ...bucket, Key: key });
}

if (publishNativeStable) {
  try {
    // 上传并验证全部版本制品后，最后替换稳定频道的签名和清单。
    await uploadStable(signatureKey, Buffer.from(release.signature), signatureType);
    await uploadStable(location.manifestKey, release.manifestBytes, manifestType);
  } catch (error) {
    try {
      await restoreStable(signatureKey, previousSignature, signatureType);
      await restoreStable(location.manifestKey, previousManifest, manifestType);
    } catch {
      throw new Error("NSH 稳定清单发布失败，且无法恢复发布前的频道状态", { cause: error });
    }
    throw error;
  }
  console.log(`已发布 NSH 稳定更新 ${tag}`);
}

if (tauriUpdate) {
  try {
    await uploadStable(tauriManifestKey, tauriUpdate.manifest, manifestType);
  } catch (error) {
    try {
      await restoreStable(tauriManifestKey, tauriUpdate.previous, manifestType);
    } catch {
      throw new Error("Tauri 稳定清单发布失败，且无法恢复发布前的频道状态", { cause: error });
    }
    throw error;
  }
  console.log(`已发布旧版 Tauri 升级 ${tag}`);
}
