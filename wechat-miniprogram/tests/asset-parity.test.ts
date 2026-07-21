import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const desktopIconDir = "../desktop/static/icons";
const miniIconDir = "miniprogram/assets/icons";

const assetPairs = [
  ["../desktop/static/brand-logo.png", "miniprogram/assets/brand-logo.png"],
  ["../desktop/static/logo.png", "miniprogram/assets/logo.png"],
  ["../desktop/static/icon.png", "miniprogram/assets/icon.png"],
  ...readdirSync(desktopIconDir)
    .filter((file) => file.endsWith(".svg"))
    .sort()
    .map((file) => [`${desktopIconDir}/${file}`, `${miniIconDir}/${file}`] as const),
] as const;

test("mini-program reuses desktop visual assets byte-for-byte", () => {
  for (const [desktopAsset, miniAsset] of assetPairs) {
    assert.equal(hash(desktopAsset), hash(miniAsset), miniAsset);
  }
});

function hash(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
