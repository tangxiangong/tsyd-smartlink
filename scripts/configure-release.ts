import { decodeKey, otaLocation, readProject, releaseLocation, releaseVersion, requireEnv } from "./release";

const config = await readProject();
const tag = process.env.SMARTLINK_RELEASE_TAG?.trim();
const updateUrl = process.env.SMARTLINK_UPDATE_URL?.trim();
const publicKey = process.env.SMARTLINK_UPDATE_PUBLIC_KEY?.trim();
if (tag && releaseVersion(tag) !== config.version) {
  throw new Error("发布标签与项目版本不一致");
}

// 手动编译仍可生成测试包，正式 Release 必须绑定自带更新器的发布源。
if (tag || publicKey || updateUrl) {
  const verifiedKey = requireEnv("SMARTLINK_UPDATE_PUBLIC_KEY");
  decodeKey(verifiedKey, 32);
  const { updater } = releaseLocation(tag || `v${config.version}`);
  const root = requireEnv("SMARTLINK_OTA_ROOT_PUBLIC_KEY");
  decodeKey(root, 32);
  const ota = otaLocation(config.version);
  config.build = ota.build;
  config.updater = { url: ota.url, publicKey: verifiedKey, packages: { roots: [root] }, channels: { stable: updater.href } };
  await Bun.write("nsh.json", JSON.stringify(config, null, 2) + "\n");
}
