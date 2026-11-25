import { copyFile, lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  androidFilename, collectRunnerArtifacts, decodeKey, prepareNotes, readProject, releaseLocation,
  releaseVersion, requireEnv, signInstallers, verifyRelease,
} from "./release";

const tag = requireEnv("SMARTLINK_RELEASE_TAG");
const config = await readProject();
const version = releaseVersion(tag);
const { updater, versionUrl } = releaseLocation(tag);
const publicKey = requireEnv("SMARTLINK_UPDATE_PUBLIC_KEY");
const privateKey = requireEnv("SMARTLINK_UPDATE_PRIVATE_KEY");
delete process.env.SMARTLINK_UPDATE_PRIVATE_KEY;
decodeKey(publicKey, 32);
decodeKey(privateKey, 32);
if (version !== config.version || config.updater?.channels.stable !== updater.href ||
  config.updater.publicKey !== publicKey) {
  throw new Error("生成签名清单前必须校验项目版本及更新配置");
}

const artifactDirectory = path.resolve(process.argv[2] || ".nsh/release/artifacts");
const destination = path.resolve(process.argv[3] || ".nsh/release/publish");
const history = await Bun.file(path.join(artifactDirectory, "release-history.json")).json();
const notes = await prepareNotes(history, tag);
const artifacts = await collectRunnerArtifacts(artifactDirectory, version);
try {
  await lstat(destination);
  throw new Error("签名制品输出目录已存在");
} catch (error) {
  if ((error as { code?: string }).code !== "ENOENT") throw error;
}

await mkdir(path.dirname(destination), { recursive: true });
const temporary = await mkdtemp(path.join(path.dirname(destination), ".smartlink-release-"));
try {
  const staging = path.join(temporary, "publish");
  await mkdir(staging);
  const archives: string[] = [];
  for (const source of artifacts) {
    const file = path.join(staging, path.basename(source));
    await copyFile(source, file);
    if (file.endsWith(".tar.gz") || file.endsWith(".zip")) archives.push(file);
  }
  const apk = androidFilename(version);
  const secret = path.join(temporary, "update.secret");
  const english = path.join(temporary, "en.md");
  const chinese = path.join(temporary, "zh-CN.md");
  await writeFile(secret, privateKey + "\n", { flag: "wx", mode: 0o600 });
  await writeFile(english, notes.en);
  await writeFile(chinese, notes["zh-CN"]);
  const process = Bun.spawn([
    "nsh", "update-manifest", ...archives, "--key", secret,
    "--notes", english, "--notes", `en=${english}`, "--notes", `zh-CN=${chinese}`,
    "--link", `android=${new URL(apk, versionUrl).href}`, "--base-url", versionUrl, "--out", staging,
  ], { stdout: "inherit", stderr: "inherit" });
  if (await process.exited !== 0) throw new Error("NSH 更新清单生成或签名失败");
  await signInstallers(staging, config, privateKey);
  await verifyRelease(staging, tag, config.id, publicKey, versionUrl);
  // 校验完毕才将归档移入上传目录，失败时由临时目录清理私钥和半成品。
  await rename(staging, destination);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
