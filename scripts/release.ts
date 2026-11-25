import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const archiveExtensions = {
  "macos-aarch64": ".tar.gz",
  "macos-x86_64": ".tar.gz",
  "windows-aarch64": ".zip",
  "windows-x86_64": ".zip",
  "linux-aarch64": ".tar.gz",
  "linux-x86_64": ".tar.gz",
} as const;
const platformArtifacts = {
  "macos-aarch64": "smartlink-macos-arm64",
  "macos-x86_64": "smartlink-macos-x64",
  "windows-aarch64": "smartlink-windows-arm64",
  "windows-x86_64": "smartlink-windows-x64",
  "linux-aarch64": "smartlink-linux-arm64",
  "linux-x86_64": "smartlink-linux-x64",
} as const;
const platforms = Object.keys(archiveExtensions) as (keyof typeof archiveExtensions)[];
const basenamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const installerPattern = /(?:\.dmg|-setup\.exe|\.deb|\.rpm|\.AppImage)$/;
const installersByOS = {
  macos: [".dmg"],
  windows: ["-setup.exe"],
  linux: [".deb", ".rpm", ".AppImage"],
} as const;
const languages = ["en", "zh-CN"] as const;
const signatureContext = Buffer.from("nsh-updater-manifest\0");
const installerContext = Buffer.from("smartlink-release-installers\0");
const ed25519PublicPrefix = Buffer.from("302a300506032b6570032100", "hex");
const ed25519PrivatePrefix = Buffer.from("302e020100300506032b657004220420", "hex");
const installerManifest = "release-installers.json";
const installerSignature = installerManifest + ".sig";

export interface ProjectConfig {
  id: string;
  version: string;
  build: number;
  updater?: { url: string; publicKey: string; packages: { roots: string[] }; channels: { stable: string } };
}

export interface ReleaseFile {
  filename: string;
  location: string;
  size: number;
  sha256: string;
}

interface PublishedRelease {
  tagName: string;
  isDraft?: boolean;
  isPrerelease?: boolean;
}

interface InstallerManifest {
  id: string;
  version: string;
  files: Record<string, Pick<ReleaseFile, "size" | "sha256">>;
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少发布配置 ${name}`);
  return value;
}

export function releaseVersion(tag: string): string {
  if (!tag.startsWith("v") || !stableVersion.test(tag.slice(1))) {
    throw new Error("桌面稳定发布标签必须使用 vX.Y.Z");
  }
  return tag.slice(1);
}

export async function readProject(): Promise<ProjectConfig> {
  const config: ProjectConfig = await Bun.file("nsh.json").json();
  const { version } = await Bun.file("package.json").json();
  const cargo = Bun.TOML.parse(await Bun.file("Cargo.toml").text()) as {
    workspace?: { package?: { version?: string } };
  };
  if (!stableVersion.test(config.version) || config.version !== version ||
    config.version !== cargo.workspace?.package?.version) {
    throw new Error("Cargo workspace、nsh.json 和 package.json 必须使用同一稳定版本");
  }
  return config;
}

export function releaseLocation(tag: string, environment = process.env) {
  releaseVersion(tag);
  const bucket = environment.COS_BUCKET?.trim() || "tsyd-1302963684";
  const region = environment.COS_REGION?.trim() || "ap-guangzhou";
  if (!/^[a-z0-9][a-z0-9-]*-\d+$/.test(bucket) || !/^[a-z0-9][a-z0-9-]*$/.test(region)) {
    throw new Error("COS 存储桶或地域配置无效");
  }
  // 旧安装包继续读取原频道，NSH 清单在独立路径发布。
  const manifestKey = "smartlink-native/stable/latest.json";
  const updater = new URL(
    environment.SMARTLINK_UPDATE_URL?.trim() || `https://${bucket}.cos.${region}.myqcloud.com/${manifestKey}`,
  );
  if (updater.protocol !== "https:" || updater.username || updater.password ||
    updater.search || updater.hash || updater.pathname !== `/${manifestKey}`) {
    throw new Error(`NSH 更新地址须使用 HTTPS，路径为 /${manifestKey}`);
  }
  const versionKey = `smartlink-native/releases/${tag}`;
  const versionUrl = `${updater.origin}/${versionKey}/`;
  return { bucket, region, manifestKey, updater, versionKey, versionUrl };
}

export function otaLocation(version: string, revision = 0) {
  const [major, minor, patch] = releaseVersion(`v${version}`).split(".").map(Number);
  const build = ((major * 100 + minor) * 1000 + patch) * 1000 + revision;
  if (minor >= 100 || patch >= 1000 || !Number.isInteger(revision) || revision < 0 ||
    revision >= 1000 || build <= 0 || build > 2100000000) throw new Error("版本超出 Android / OTA 构建号范围");
  const key = `smartlink-native/ota/v${version}`;
  const url = new URL(`/${key}/latest.json`, releaseLocation(`v${version}`).updater).href;
  return { build, key, url };
}

export const androidFilename = (version: string) => `TSYD-SmartLink-${version}-android.apk`;

export function decodeKey(value: string, size: number): Buffer {
  const trimmed = value.trim();
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length !== size || decoded.toString("base64") !== trimmed) {
    throw new Error("NSH 签名配置的 Base64 编码或长度无效");
  }
  return decoded;
}

function archiveTarget(filename: string, version: string) {
  return platforms.find((platform) => filename.endsWith(`-${version}-${platform}${archiveExtensions[platform]}`));
}

function isInstaller(filename: string, version: string) {
  return filename === androidFilename(version) || installerPattern.test(filename) &&
    (filename.includes(`-${version}-`) || filename.includes(`_${version}_`));
}

function includedFiles(filenames: string[], version: string): string[] {
  return filenames.filter((name) => basenamePattern.test(name) &&
    (archiveTarget(name, version) || isInstaller(name, version)));
}

function requireArchives(filenames: string[], version: string): string[] {
  const archives = new Map<string, string>();
  for (const filename of filenames) {
    const platform = archiveTarget(filename, version);
    if (!platform) continue;
    if (archives.has(platform)) throw new Error(`发现重复的 ${platform} 更新归档`);
    archives.set(platform, filename);
  }
  for (const platform of platforms) {
    if (!archives.has(platform)) throw new Error(`缺少 ${platform} 更新归档`);
  }
  return Array.from(archives.values());
}

export async function collectRunnerArtifacts(artifactDirectory: string, version: string): Promise<string[]> {
  const names = new Set<string>();
  const files: string[] = [];
  for (const platform of platforms) {
    const directory = path.join(artifactDirectory, platformArtifacts[platform]);
    const filenames = includedFiles(await readdir(directory), version);
    const expectedArchives = filenames.filter((filename) => archiveTarget(filename, version));
    if (expectedArchives.length !== 1 || archiveTarget(expectedArchives[0], version) !== platform) {
      throw new Error(`构建制品缺少正确的 ${platform} 更新归档`);
    }
    const os = platform.split("-")[0] as keyof typeof installersByOS;
    for (const extension of installersByOS[os]) {
      if (filenames.filter((filename) => filename.endsWith(extension)).length !== 1) {
        throw new Error(`构建制品需要恰好一个 ${platform} 的 ${extension} 安装包`);
      }
    }
    for (const filename of filenames) {
      if (names.has(filename)) throw new Error(`构建制品文件名重复 ${filename}`);
      names.add(filename);
      const location = path.join(directory, filename);
      await requireRegularFile(location);
      files.push(location);
    }
  }
  requireArchives([...names], version);
  const apk = androidFilename(version);
  if (names.has(apk)) throw new Error(`桌面构建制品不应包含 ${apk}`);
  const android = path.join(artifactDirectory, "smartlink-android", apk);
  await requireRegularFile(android);
  files.push(android);
  return files;
}

export async function prepareNotes(history: PublishedRelease[], releaseTag: string) {
  const version = releaseVersion(releaseTag);
  if (!Array.isArray(history)) throw new Error("GitHub Release 历史格式无效");
  const published = new Set(history.filter((release) =>
    !release.isDraft && !release.isPrerelease &&
    typeof release.tagName === "string" && release.tagName.startsWith("v") &&
    stableVersion.test(release.tagName.slice(1)) &&
    Bun.semver.order(release.tagName.slice(1), version) <= 0
  ).map(({ tagName }) => tagName));
  if (!published.has(releaseTag)) throw new Error(`未找到已发布的稳定版本 ${releaseTag}`);

  const sections = { en: [] as string[], "zh-CN": [] as string[] };
  for (const tag of [...published].sort((left, right) => Bun.semver.order(right.slice(1), left.slice(1)))) {
    for (const language of languages) {
      let notes = (await readFile(path.join("release-notes", tag, `${language}.md`), "utf8")).trim();
      const title = new RegExp(`^# TSYD SmartLink(?: Desktop)? ${tag.replaceAll(".", "\\.")}\\s*\\r?\\n`, "i");
      notes = notes.replace(title, "").trim();
      if (!notes) throw new Error(`${tag} 的 ${language} 更新说明为空`);
      sections[language].push(`# TSYD SmartLink ${tag}\n\n${notes}`);
    }
  }
  return { en: sections.en.join("\n\n") + "\n", "zh-CN": sections["zh-CN"].join("\n\n") + "\n" };
}

async function requireRegularFile(location: string) {
  if (!(await lstat(location)).isFile()) {
    throw new Error(`发布制品必须是普通文件 ${path.basename(location)}`);
  }
}

async function fingerprint(location: string): Promise<ReleaseFile> {
  await requireRegularFile(location);
  const file = Bun.file(location);
  const hasher = createHash("sha256");
  let size = 0;
  for await (const chunk of file.stream()) {
    size += chunk.length;
    hasher.update(chunk);
  }
  if (size === 0) throw new Error(`发布制品为空 ${path.basename(location)}`);
  return { filename: path.basename(location), location, size, sha256: hasher.digest("hex") };
}

function verifySignature(publicKey: string, context: Buffer, contents: Uint8Array, signature: string) {
  const key = createPublicKey({
    key: Buffer.concat([ed25519PublicPrefix, decodeKey(publicKey, 32)]),
    format: "der",
    type: "spki",
  });
  return verify(null, Buffer.concat([context, contents]), key, decodeKey(signature, 64));
}

export function signedManifest(publicKey: string, contents: Uint8Array, signature: string) {
  // GitHub 重发沿用 NSH 签过的原始字节，域前缀来自 0.6.0 的 nsh-updater。
  if (!verifySignature(publicKey, signatureContext, contents, signature)) {
    throw new Error("NSH 更新清单签名无效");
  }
  return JSON.parse(Buffer.from(contents).toString("utf8")) as {
    id: string;
    version: string;
    platforms: Record<string, { url: string; size: number; sha256: string }>;
    package?: { url: string; size: number; sha256: string; version: string; build: number };
    localizedNotes: Record<string, { url: string; sha256: string }>;
  };
}

export async function signInstallers(directory: string, config: ProjectConfig, privateKey: string) {
  const filenames = includedFiles(await readdir(directory), config.version);
  const manifest: InstallerManifest = { id: config.id, version: config.version, files: {} };
  for (const filename of filenames.filter((name) => isInstaller(name, config.version)).sort()) {
    const { size, sha256 } = await fingerprint(path.join(directory, filename));
    manifest.files[filename] = { size, sha256 };
  }
  const contents = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  const key = createPrivateKey({
    key: Buffer.concat([ed25519PrivatePrefix, decodeKey(privateKey, 32)]),
    format: "der",
    type: "pkcs8",
  });
  // 系统安装包不进入 NSH 更新清单，发版以单独的签名覆盖其下载内容。
  const signature = sign(null, Buffer.concat([installerContext, contents]), key).toString("base64");
  await writeFile(path.join(directory, installerManifest), contents, { flag: "wx" });
  await writeFile(path.join(directory, installerSignature), signature + "\n", { flag: "wx" });
}

export async function verifyRelease(
  directory: string,
  tag: string,
  appId: string,
  publicKey: string,
  versionUrl: string,
) {
  const version = releaseVersion(tag);
  async function readAsset(filename: string) {
    const location = path.join(directory, filename);
    await requireRegularFile(location);
    return readFile(location);
  }

  const manifestBytes = await readAsset("latest.json");
  const signature = (await readAsset("latest.json.sig")).toString("utf8");
  const manifest = signedManifest(publicKey, manifestBytes, signature);
  if (manifest.id !== appId || manifest.version !== version ||
    Object.keys(manifest.platforms ?? {}).length !== platforms.length + Number(!!manifest.platforms?.android)) {
    throw new Error("更新清单的应用、版本或平台数与发布配置不匹配");
  }
  const filenames = includedFiles(await readdir(directory), version);
  requireArchives(filenames, version);
  const installerBytes = await readAsset(installerManifest);
  const installerSig = (await readAsset(installerSignature)).toString("utf8");
  if (!verifySignature(publicKey, installerContext, installerBytes, installerSig)) {
    throw new Error("系统安装包清单签名无效");
  }
  const installers = JSON.parse(installerBytes.toString("utf8")) as InstallerManifest;
  const installerNames = filenames.filter((name) => isInstaller(name, version));
  if (installers.id !== appId || installers.version !== version ||
    Object.keys(installers.files ?? {}).length !== installerNames.length) {
    throw new Error("系统安装包清单与发布配置不一致");
  }

  const apk = androidFilename(version);
  if (manifest.platforms.android || filenames.includes(apk)) {
    if (!filenames.includes(apk) || manifest.platforms.android?.url !== new URL(apk, versionUrl).href) {
      throw new Error("Android 更新链接与已签名安装包不一致");
    }
  }
  const files: ReleaseFile[] = [];
  for (const filename of filenames) {
    const file = await fingerprint(path.join(directory, filename));
    const platform = archiveTarget(filename, version);
    if (platform) {
      const entry = manifest.platforms[platform];
      if (!entry || new URL(entry.url).href !== new URL(encodeURIComponent(filename), versionUrl).href ||
        entry.size !== file.size || entry.sha256 !== file.sha256) {
        throw new Error(`更新归档与签名清单不一致 ${filename}`);
      }
    } else {
      const entry = installers.files[filename];
      if (!entry || entry.size !== file.size || entry.sha256 !== file.sha256) {
        throw new Error(`系统安装包与签名清单不一致 ${filename}`);
      }
    }
    files.push(file);
  }
  if (Object.keys(manifest.localizedNotes ?? {}).length !== languages.length) {
    throw new Error("签名清单缺少双语更新说明");
  }
  for (const language of languages) {
    const filename = `notes.${language}.md`;
    const file = await fingerprint(path.join(directory, filename));
    const entry = manifest.localizedNotes[language];
    if (!entry || new URL(entry.url).href !== new URL(filename, versionUrl).href || entry.sha256 !== file.sha256) {
      throw new Error(`更新说明与签名清单不一致 ${filename}`);
    }
    files.push(file);
  }
  files.push(
    await fingerprint(path.join(directory, installerManifest)),
    await fingerprint(path.join(directory, installerSignature)),
  );
  return { manifest, manifestBytes, signature, files };
}
