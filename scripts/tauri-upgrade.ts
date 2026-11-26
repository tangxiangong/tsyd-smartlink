import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { releaseVersion, requireEnv, type ReleaseFile } from "./release";

export const tauriUpgradeTag = "v0.6.1";
// Published Tauri applications use this endpoint and public key.
export const tauriUpdateEndpoint = new URL("https://tsyd-1302963684.cos.ap-guangzhou.myqcloud.com/smartlink/stable/latest.json");
const tauriPublicKey = "RWTQZUpVnSt0DTWfE2N/aGhKlqQVPJhPg2wVAfwvXGhy9uStMJI6/h2C";

// The old updater cannot check the macOS version before replacing its .app.
const targets = {
  "windows-aarch64": "windows-aarch64-setup.exe",
  "windows-x86_64": "windows-x86_64-setup.exe",
} as const;

interface TauriManifest {
  version: string;
  notes?: string;
  platforms?: Record<string, { url: string; signature: string }>;
}

function releaseFile(files: ReleaseFile[], filename: (name: string) => boolean) {
  const matched = files.filter(file => filename(file.filename));
  if (matched.length !== 1) throw new Error("Tauri 升级所需的发布制品缺失或重复");
  return matched[0];
}

async function sign(file: ReleaseFile, version: string, directory: string, key: string) {
  const input = path.join(directory, file.filename);
  await copyFile(file.location, input);
  const signing = Bun.spawn([
    process.execPath, "x", "--no-install", "-p", "@tauri-apps/cli", "tauri", "signer", "sign",
    "--app-version", version, input,
  ], {
    env: {
      PATH: process.env.PATH,
      TAURI_SIGNING_PRIVATE_KEY: key,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD,
    },
    stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  if (await signing.exited !== 0) throw new Error(`Tauri 升级签名失败 ${file.filename}`);

  return (await readFile(`${input}.sig`, "utf8")).trim();
}

async function verifySignature(file: ReleaseFile, signature: string, directory: string) {
  const decoded = Buffer.from(signature, "base64");
  if (decoded.toString("base64") !== signature) throw new Error(`Tauri 签名格式无效 ${file.filename}`);
  const signaturePath = path.join(directory, `${file.filename}.minisig`);
  await writeFile(signaturePath, decoded);
  const verification = Bun.spawn([
    "minisign", "-V", "-q", "-P", tauriPublicKey, "-m", file.location, "-x", signaturePath,
  ], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  if (await verification.exited !== 0) throw new Error(`Tauri 升级签名与已发布公钥不匹配 ${file.filename}`);
}

export async function prepareTauriUpdate(version: string, files: ReleaseFile[], versionUrl: string, previous: Buffer | null) {
  const published: TauriManifest | null = previous && JSON.parse(previous.toString("utf8"));
  const order = published ? Bun.semver.order(releaseVersion(`v${published.version.replace(/^v/, "")}`), version) : -1;
  if (order > 0) throw new Error("Tauri 稳定频道已有更高版本");
  const assets = Object.entries(targets).map(([target, suffix]) => {
    const file = releaseFile(files, filename => filename.endsWith(`-${version}-${suffix}`));
    return { target, file, url: new URL(encodeURIComponent(file.filename), versionUrl).href };
  });

  const directory = await mkdtemp(path.join(tmpdir(), "smartlink-tauri-update-"));
  try {
    if (previous && published && order === 0) {
      if (Object.keys(published.platforms ?? {}).length !== assets.length * 2) {
        throw new Error("已发布的同版本 Tauri 升级清单与预期平台不一致");
      }
      for (const { target, file, url } of assets) {
        const entry = published.platforms?.[target];
        const alias = published.platforms?.[`${target}-nsis`];
        if (entry?.url !== url || alias?.url !== url || typeof entry.signature !== "string" || alias.signature !== entry.signature) {
          throw new Error(`已发布的同版本 Tauri 升级条目与制品不一致 ${target}`);
        }
        await verifySignature(file, entry.signature, directory);
      }
      return { bytes: previous, reused: true };
    }

    const key = requireEnv("TAURI_SIGNING_PRIVATE_KEY");
    const platforms: Record<string, { url: string; signature: string }> = {};
    for (const { target, file, url } of assets) {
      const signature = await sign(file, version, directory, key);
      await verifySignature(file, signature, directory);
      const entry = { url, signature };
      platforms[target] = platforms[`${target}-nsis`] = entry;
    }

    const sections: string[] = [];
    for (const locale of ["zh-CN", "en"]) {
      const file = releaseFile(files, filename => filename === `notes.${locale}.md`);
      const markdown = await readFile(file.location, "utf8");
      const [current] = markdown.split(/\n(?=# TSYD SmartLink v)/, 1);
      const body = current.replace(`# TSYD SmartLink v${version}\n`, "").trim();
      if (!body) throw new Error(`缺少 ${locale} 更新说明`);
      sections.push(`<!-- locale:${locale} -->\n${body}\n<!-- /locale -->`);
    }
    const previousNotes = typeof published?.notes === "string" ? published.notes.trim() : "";
    const notes = [`# TSYD SmartLink v${version}`, ...sections, previousNotes].filter(Boolean).join("\n\n");
    const bytes = Buffer.from(JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2) + "\n");
    return { bytes, reused: false };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
