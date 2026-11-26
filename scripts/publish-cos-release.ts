import { createReadStream } from "node:fs";
import COS from "cos-nodejs-sdk-v5";
import {
  decodeKey, readProject, releaseLocation, releaseVersion, requireEnv, signedManifest, verifyRelease,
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
const nativeSignatureHeader = "x-cos-meta-nsh-signature";
const signatureBytesPrefix = "base64:";
const signatureBytes = Buffer.from(release.signature);
async function snapshot(key: string) {
  try {
    return await cos.getObject({ ...bucket, Key: key });
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw new Error(`读取 COS 频道状态失败 ${key}`);
  }
}

type PublishedNativeManifest = {
  manifest: ReturnType<typeof signedManifest>;
  bytes: Buffer;
  signature: Buffer;
  signatureSource: "metadata" | "detached" | "release";
};

function verifyNativePair(bytes: Buffer, signature: Buffer) {
  try {
    return signedManifest(publicKey, bytes, signature.toString("utf8"));
  } catch {
    return null;
  }
}

function hasValidSignatureEncoding(signature: Buffer) {
  try {
    decodeKey(signature.toString("utf8"), 64);
    return true;
  } catch {
    return false;
  }
}

async function readPublishedNativeManifest(): Promise<PublishedNativeManifest | null> {
  // 通过存储桶读取当前对象，避免公网入口缓存旧版本或把缺失的对象报告为权限错误。
  const previousManifest = await snapshot(location.manifestKey);
  const recordedSignature: unknown = previousManifest?.headers?.[nativeSignatureHeader];
  if (previousManifest && typeof recordedSignature === "string") {
    const signature = recordedSignature.startsWith(signatureBytesPrefix)
      ? Buffer.from(recordedSignature.slice(signatureBytesPrefix.length), "base64")
      : Buffer.from(recordedSignature);
    const manifest = verifyNativePair(previousManifest.Body, signature);
    if (manifest) return { manifest, bytes: previousManifest.Body, signature, signatureSource: "metadata" };
  }
  const previousSignature = (await snapshot(signatureKey))?.Body;
  if (!previousManifest && !previousSignature) return null;
  if (previousManifest && previousSignature) {
    const manifest = verifyNativePair(previousManifest.Body, previousSignature);
    if (manifest) {
      return { manifest, bytes: previousManifest.Body, signature: previousSignature, signatureSource: "detached" };
    }
  }
  if (previousManifest?.Body.equals(release.manifestBytes)) {
    // 格式有效的独立签名可能来自中断的更高版本发布。
    if (recordedSignature === undefined && (!previousSignature || !hasValidSignatureEncoding(previousSignature))) {
      return {
        manifest: release.manifest,
        bytes: previousManifest.Body,
        signature: signatureBytes,
        signatureSource: "release",
      };
    }
    if (!previousSignature) return null;
  }
  if (recordedSignature !== undefined) throw new Error("COS 清单的 NSH 签名元数据无效");
  // 旧发布器先写签名，只有本次已验签的发布制品可以证明中断的目标版本。
  if (previousSignature?.equals(signatureBytes)) {
    if (!previousManifest) return null;
    const { id, version: previousVersion } = JSON.parse(previousManifest.Body.toString("utf8"));
    if (id === config.id && typeof previousVersion === "string" &&
      Bun.semver.order(releaseVersion(`v${previousVersion}`), version) < 0) return null;
  }
  throw new Error("NSH 稳定清单和签名缺少一致的签名证据，请用中断的发布标签重试");
}

const published = await readPublishedNativeManifest();
let publishNativeStable = true;
if (published) {
  if (published.manifest.id !== config.id) {
    throw new Error("稳定发布不能覆盖其他应用的 NSH 更新清单");
  }
  if (Bun.semver.order(releaseVersion(`v${published.manifest.version}`), version) > 0) {
    if (tag !== tauriUpgradeTag) throw new Error("稳定发布不能覆盖更高版本的 NSH 更新清单");
    // A failed Tauri bridge can still be repaired after NSH has advanced.
    publishNativeStable = false;
  }
}
const reusedNative = published?.manifest.version === version ? published : null;
if (reusedNative && !reusedNative.bytes.equals(release.manifestBytes)) {
  throw new Error("相同版本不能替换已验签的 NSH 清单");
}

// Prepare and verify the one-time bridge before changing either stable feed.
const tauriUpdate = tag === tauriUpgradeTag ? await prepareTauriBridge() : null;
async function prepareTauriBridge() {
  if (`${location.bucket}.cos.${location.region}.myqcloud.com` !== tauriUpdateEndpoint.hostname) {
    throw new Error("Tauri 升级必须发布到已安装旧版使用的 COS 存储桶");
  }
  const previous = (await snapshot(tauriManifestKey))?.Body ?? null;
  const manifest = await prepareTauriUpdate(version, release.files, location.versionUrl, previous);
  return { previous, ...manifest };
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
  if (key.endsWith(".apk")) return "application/vnd.android.package-archive";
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
  if (existing && !unchanged) {
    throw new Error(`同一版本的 COS 制品内容冲突 ${file.filename}`);
  }
  if (!unchanged || reset) {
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

function writeStable(key: string, bytes: Buffer, contentType: string, headers?: COS.Headers) {
  return upload(key, {
    Body: bytes,
    ContentLength: bytes.length,
    ContentType: contentType,
    CacheControl: stable,
    Headers: headers,
  });
}

function readableBytes(key: string, bytes: Buffer) {
  return readable(key, async (response) => response.ok &&
    Buffer.from(await response.arrayBuffer()).equals(bytes), "GET");
}

const manifestType = "application/json; charset=utf-8";
const signatureType = "application/octet-stream";

if (publishNativeStable) {
  const bytes = reusedNative?.bytes ?? release.manifestBytes;
  let signature = reusedNative?.signature ?? signatureBytes;
  let hasValidDetachedSignature = reusedNative?.signatureSource === "detached";
  if (reusedNative?.signatureSource === "metadata") {
    const detached = (await snapshot(signatureKey))?.Body;
    if (detached && verifyNativePair(bytes, detached)) {
      signature = detached;
      hasValidDetachedSignature = true;
    }
  }

  const writeManifest = !reusedNative || reset;
  const writeSignature = !hasValidDetachedSignature || reset;
  // 保留签名文件的全部字节，清单和恢复证据随同一个对象写入。
  const manifestSignature = signatureBytesPrefix + signature.toString("base64");
  if (writeManifest) {
    await writeStable(location.manifestKey, bytes, manifestType, {
      [nativeSignatureHeader]: manifestSignature,
    });
  }
  if (writeSignature) await writeStable(signatureKey, signature, signatureType);
  await Promise.all([
    readableBytes(location.manifestKey, bytes),
    readableBytes(signatureKey, signature),
  ]);
  if (writeManifest) {
    const recorded = await snapshot(location.manifestKey);
    if (!recorded || recorded.headers?.[nativeSignatureHeader] !== manifestSignature ||
      !recorded.Body.equals(bytes)) {
      throw new Error("COS 未保存与 NSH 清单匹配的签名元数据");
    }
  }
  console.log(`${writeManifest || writeSignature ? "已发布" : "已验证"} NSH 稳定更新 ${tag}`);
}

if (tauriUpdate) {
  const { bytes, reused, previous } = tauriUpdate;
  try {
    if (!reused || reset) await writeStable(tauriManifestKey, bytes, manifestType);
    await readableBytes(tauriManifestKey, bytes);
  } catch (error) {
    if (reused) throw error;
    try {
      if (previous) {
        await writeStable(tauriManifestKey, previous, manifestType);
        await readableBytes(tauriManifestKey, previous);
      } else {
        await cos.deleteObject({ ...bucket, Key: tauriManifestKey });
      }
    } catch {
      throw new Error("Tauri 稳定清单发布失败，且无法恢复发布前的频道状态", { cause: error });
    }
    throw error;
  }
  console.log(`${reused ? "已验证" : "已发布"}旧版 Tauri 升级 ${tag}`);
}
