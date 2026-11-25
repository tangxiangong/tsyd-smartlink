import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { androidFilename, otaLocation, releaseLocation, verifyRelease } from "../scripts/release";

test("all OTA revisions stay below the next Android host build", () => {
  expect(otaLocation("0.6.1", 999).build + 1).toBe(otaLocation("0.6.2").build);
  expect(otaLocation("0.6.1", 1).url).toBe(otaLocation("0.6.1").url);
  expect(otaLocation("0.6.1").url).not.toBe(otaLocation("0.6.2").url);
  for (const revision of [-1, 0.5, 1000]) expect(() => otaLocation("0.6.1", revision)).toThrow();
});

test("release preparation signs the Android APK and binds its download link", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "smartlink-release-"));
  const version = "1.2.3";
  const tag = "v" + version;
  const id = "com.tsydmed.smartlink";
  const publicKey = "iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w=";
  const env = { ...process.env, SMARTLINK_RELEASE_TAG: tag, SMARTLINK_UPDATE_PUBLIC_KEY: publicKey,
    SMARTLINK_OTA_ROOT_PUBLIC_KEY: publicKey, SMARTLINK_UPDATE_PRIVATE_KEY: Buffer.alloc(32, 1).toString("base64") };
  const put = async (name: string, contents: string) => {
    const file = path.join(directory, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents);
  };
  const run = async (script: string, ...args: string[]) => {
    const child = Bun.spawn([process.execPath, path.resolve(import.meta.dir, "../scripts", script), ...args],
      { cwd: directory, env, stderr: "pipe", stdout: "ignore" });
    const errors = await new Response(child.stderr).text();
    if (await child.exited !== 0) throw new Error(errors);
  };
  try {
    await put("nsh.json", JSON.stringify({ id, version, name: "SmartLink", build: 1 }));
    await put("App.tsx", "");
    await put("package.json", JSON.stringify({ version }));
    await put("Cargo.toml", `[workspace.package]\nversion = "${version}"\n`);
    for (const locale of ["en", "zh-CN"]) await put(`release-notes/${tag}/${locale}.md`, "notes");
    await put("artifacts/release-history.json", JSON.stringify([{ tagName: tag }]));
    for (const [os, extensions] of Object.entries({
      macos: [".tar.gz", ".dmg"], linux: [".tar.gz", ".deb", ".rpm", ".AppImage"], windows: [".zip", "-setup.exe"],
    })) {
      for (const [runner, arch] of [["arm64", "aarch64"], ["x64", "x86_64"]]) {
        for (const ext of extensions) {
          await put(`artifacts/smartlink-${os}-${runner}/SmartLink-${version}-${os}-${arch}${ext}`, "fixture");
        }
      }
    }
    const apk = androidFilename(version);
    await put("artifacts/smartlink-android/" + apk, "APK fixture");
    await run("configure-release.ts");
    await run("prepare-release.ts", "artifacts", "publish");
    const { versionUrl } = releaseLocation(tag);
    const verify = () => verifyRelease(path.join(directory, "publish"), tag, id, publicKey, versionUrl);
    const release = await verify();
    expect(release.manifest.platforms.android.url).toBe(new URL(apk, versionUrl).href);
    expect(release.files.some(file => file.filename === apk)).toBe(true);
    await put("publish/" + apk, "changed");
    await expect(verify()).rejects.toThrow("系统安装包与签名清单不一致");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
