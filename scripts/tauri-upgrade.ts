import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { requireEnv, type ReleaseFile } from "./release";

export const tauriUpgradeTag = "v0.6.1";
// Published Tauri applications use this endpoint and public key.
export const tauriUpdateEndpoint = new URL("https://tsyd-1302963684.cos.ap-guangzhou.myqcloud.com/smartlink/stable/latest.json");
const tauriPublicKey = "RWTQZUpVnSt0DTWfE2N/aGhKlqQVPJhPg2wVAfwvXGhy9uStMJI6/h2C";

const targets = {
  "darwin-aarch64": { installer: "app", suffix: "macos-aarch64.tar.gz" },
  "darwin-x86_64": { installer: "app", suffix: "macos-x86_64.tar.gz" },
  "windows-aarch64": { installer: "nsis", suffix: "windows-aarch64-setup.exe" },
  "windows-x86_64": { installer: "nsis", suffix: "windows-x86_64-setup.exe" },
} as const;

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

  const signaturePath = `${input}.sig`;
  const signature = (await readFile(signaturePath, "utf8")).trim();
  const decoded = Buffer.from(signature, "base64");
  if (decoded.toString("base64") !== signature) throw new Error(`Tauri 签名格式无效 ${file.filename}`);
  await writeFile(signaturePath, decoded);
  const verification = Bun.spawn([
    "minisign", "-V", "-q", "-P", tauriPublicKey, "-m", input, "-x", signaturePath,
  ], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  if (await verification.exited !== 0) throw new Error(`Tauri 升级签名与已发布公钥不匹配 ${file.filename}`);
  return signature;
}

export async function prepareTauriUpdate(version: string, files: ReleaseFile[], versionUrl: string, previousNotes: string) {
  const key = requireEnv("TAURI_SIGNING_PRIVATE_KEY");
  const directory = await mkdtemp(path.join(tmpdir(), "smartlink-tauri-update-"));
  try {
    const platforms: Record<string, { url: string; signature: string }> = {};
    for (const [target, { installer, suffix }] of Object.entries(targets)) {
      const file = releaseFile(files, filename => filename.endsWith(`-${version}-${suffix}`));
      const entry = {
        url: new URL(encodeURIComponent(file.filename), versionUrl).href,
        signature: await sign(file, version, directory, key),
      };
      platforms[target] = platforms[`${target}-${installer}`] = entry;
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
    const notes = [`# TSYD SmartLink v${version}`, ...sections, previousNotes.trim()].filter(Boolean).join("\n\n");
    return Buffer.from(JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms }, null, 2) + "\n");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
