import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import COS from "cos-nodejs-sdk-v5";
import { otaLocation, readProject, releaseLocation, requireEnv, signedManifest } from "./release";

const config = await readProject();
const revision = Number(requireEnv("OTA_REVISION"));
const { build, key, url } = otaLocation(config.version, revision);
const { bucket, region } = releaseLocation(`v${config.version}`);
const publicKey = requireEnv("SMARTLINK_UPDATE_PUBLIC_KEY");
const commit = requireEnv("GITHUB_SHA");
if (!/^[a-f0-9]{40}$/.test(commit) || config.updater?.url !== url ||
  config.updater.publicKey !== publicKey) throw new Error("OTA 发布配置与宿主不一致");

const cos = new COS({ SecretId: requireEnv("COS_SECRET_ID"), SecretKey: requireEnv("COS_SECRET_KEY") });
const target = { Bucket: bucket, Region: region };
const manifestKey = `${key}/latest.json`;
const noCache = "no-cache, max-age=0";

async function publicBytes(address: string) {
  const response = await fetch(address, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(90_000) });
  if (!response.ok) throw new Error(`OTA 公共入口返回 HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function finish(bytes: Buffer, signature: string) {
  const entry = signedManifest(publicKey, bytes, signature).package;
  if (!entry || entry.version !== config.version || !entry.url.startsWith(new URL("./", url).href)) {
    throw new Error("OTA 清单缺少该宿主的资源包");
  }
  const downloaded = await publicBytes(entry.url);
  if (downloaded.length !== entry.size || createHash("sha256").update(downloaded).digest("hex") !== entry.sha256) {
    throw new Error("公开的 OTA 包与签名清单不一致");
  }
  // 同一对象保留恢复签名；中断后同一提交与修订号可以补发独立签名。
  await cos.putObject({ ...target, Key: manifestKey, Body: bytes, ACL: "public-read", CacheControl: noCache,
    ContentType: "application/json", Headers: { "x-cos-meta-signature": signature.trim(), "x-cos-meta-commit": commit } });
  await cos.putObject({ ...target, Key: manifestKey + ".sig", Body: Buffer.from(signature), ACL: "public-read", CacheControl: noCache });
  const [remote, sig] = await Promise.all([publicBytes(url), publicBytes(url + ".sig")]);
  signedManifest(publicKey, remote, sig.toString());
  if (!remote.equals(bytes)) throw new Error("公共入口未返回本次 OTA 清单");
}

async function publish() {
  const previous = await cos.getObject({ ...target, Key: manifestKey }).catch((error: { statusCode?: number }) => {
    if (error.statusCode === 404) return null;
    throw error;
  });
  if (previous) {
    const signature = String(previous.headers?.["x-cos-meta-signature"] ?? "");
    const manifest = signedManifest(publicKey, previous.Body, signature);
    if (manifest.id !== config.id || manifest.version !== config.version || !manifest.package) {
      throw new Error("已有 OTA 清单与宿主不匹配");
    }
    if (manifest.package.build > build) {
      if (revision === 0) return; // 重跑整包发布时保留该宿主已经收到的热更新。
      throw new Error("不能回退已发布的 OTA 修订号");
    }
    if (manifest.package.build === build) {
      if (previous.headers?.["x-cos-meta-commit"] !== commit) throw new Error("同一 OTA 修订号已用于其他提交");
      return finish(previous.Body, signature);
    }
  }

  const directory = await mkdtemp(path.join(tmpdir(), "smartlink-ota-"));
  const file = (name: string) => path.join(directory, name);
  async function nsh(...args: string[]) {
    const child = Bun.spawn(["nsh", ...args], { stdout: "inherit", stderr: "inherit" });
    if (await child.exited !== 0) throw new Error(`nsh ${args[0]} 失败`);
  }
  try {
    for (const [name, variable] of [
      ["release.secret", "SMARTLINK_OTA_RELEASE_KEY"], ["release.cert", "SMARTLINK_OTA_RELEASE_CERT"],
      ["manifest.secret", "SMARTLINK_UPDATE_PRIVATE_KEY"],
    ]) {
      await writeFile(file(name), requireEnv(variable), { mode: 0o600 });
      delete process.env[variable];
    }
    const name = `smartlink-${build}.nshpkg`;
    await nsh("publish", "App.tsx", "--build", String(build), "--key", file("release.secret"),
      "--cert", file("release.cert"), "--source-map", "none", "--out", file(name));
    const contents = await readFile(file(name));
    const hash = createHash("sha256").update(contents).digest("hex");
    const assetKey = `${key}/${hash}/${name}`;
    await nsh("update-manifest", "--package", file(name), "--key", file("manifest.secret"),
      "--base-url", new URL(`./${hash}/`, url).href, "--out", directory);
    const bytes = await readFile(file("latest.json"));
    const signature = await readFile(file("latest.json.sig"), "utf8");
    const manifest = signedManifest(publicKey, bytes, signature);
    if (manifest.id !== config.id || manifest.package?.build !== build || manifest.package.sha256 !== hash) {
      throw new Error("NSH 签发的资源包与发布目标不一致");
    }
    await cos.putObject({ ...target, Key: assetKey, Body: contents, ACL: "public-read",
      ContentType: "application/octet-stream", CacheControl: "public, max-age=31536000, immutable" });
    await finish(bytes, signature);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
await publish();
