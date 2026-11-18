import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { readProject, releaseLocation, requireEnv, verifyRelease } from "./release";

const tag = requireEnv("SMARTLINK_RELEASE_TAG");
const config = await readProject();
const { versionUrl } = releaseLocation(tag);
const directory = process.argv[2] || ".nsh/release/publish";
const signed = await verifyRelease(directory, tag, config.id, requireEnv("SMARTLINK_UPDATE_PUBLIC_KEY"), versionUrl);

async function githubApi(endpoint: string) {
  const remote = Bun.spawn(["gh", "api", endpoint], { stdout: "pipe", stderr: "inherit" });
  const response = await new Response(remote.stdout).text();
  if (await remote.exited !== 0) throw new Error("无法查询 GitHub 发布状态");
  return JSON.parse(response);
}

const release = await githubApi(`repos/{owner}/{repo}/releases/tags/${tag}`);
if (release.tag_name !== tag || release.draft || release.prerelease) {
  throw new Error(`GitHub Release ${tag} 不是已发布的稳定版本`);
}

const commit = process.env.GITHUB_SHA;
if (commit) {
  let { object } = await githubApi(`repos/{owner}/{repo}/git/ref/tags/${tag}`);
  // 注解标签需要沿 Git 标签对象找到发布事件记录的提交。
  while (object?.type === "tag" && object.sha !== commit && /^[0-9a-f]{40}$/.test(object.sha)) {
    ({ object } = await githubApi(`repos/{owner}/{repo}/git/tags/${object.sha}`));
  }
  if (object?.sha !== commit || (object.type !== "commit" && object.type !== "tag")) {
    throw new Error(`GitHub Release 标签 ${tag} 已偏离本次构建的提交`);
  }
}

const localFiles = new Map(signed.files.map((file) => [file.filename, file.sha256]));
localFiles.set("latest.json", createHash("sha256").update(signed.manifestBytes).digest("hex"));
localFiles.set("latest.json.sig", createHash("sha256").update(signed.signature).digest("hex"));
interface ReleaseAsset {
  id: number;
  name: string;
  state: string;
  size: number;
  digest: string | null;
}

const remoteAssets = new Map<string, ReleaseAsset>(release.assets.map((asset: ReleaseAsset) => [asset.name, asset]));
const missing: string[] = [];
const partialUploads: number[] = [];
for (const filename of await readdir(directory)) {
  const hash = localFiles.get(filename);
  if (!hash) throw new Error(`待上传目录包含未经校验的文件 ${filename}`);
  const asset = remoteAssets.get(filename);
  if (asset?.state === "uploaded" && asset.digest === `sha256:${hash}`) continue;
  if (asset) {
    // GitHub 的 502 上传错误可留下空 starter，重试时仅清理这种明确的占位。
    if (asset.state !== "starter" || asset.size !== 0 || asset.digest ||
      !Number.isSafeInteger(asset.id) || asset.id <= 0) {
      throw new Error(`GitHub 已发布同名但内容不同的制品 ${filename}`);
    }
    partialUploads.push(asset.id);
  }
  missing.push(path.join(directory, filename));
}
for (const id of partialUploads) {
  const remove = Bun.spawn(["gh", "api", "--method", "DELETE", `repos/{owner}/{repo}/releases/assets/${id}`], {
    stdout: "inherit", stderr: "inherit",
  });
  if (await remove.exited !== 0) throw new Error("无法清理上次上传留下的空制品");
}
if (missing.length > 0) {
  const upload = Bun.spawn(["gh", "release", "upload", tag, ...missing], {
    stdout: "inherit", stderr: "inherit",
  });
  if (await upload.exited !== 0) throw new Error("上传 GitHub Release 制品失败");
}
