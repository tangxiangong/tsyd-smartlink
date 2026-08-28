import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const sharedAssets = "../shared/assets";

test("desktop and mini-program use the single shared asset directory", () => {
  assert.equal(existsSync("miniprogram/assets"), false);
  assert.equal(lstatSync("../desktop/static/icons").isSymbolicLink(), true);
  for (const file of ["brand-logo.png", "logo.png", "icon.png"]) {
    assert.equal(lstatSync(`../desktop/static/${file}`).isSymbolicLink(), true);
    assert.deepEqual(
      readFileSync(`../desktop/static/${file}`),
      readFileSync(`${sharedAssets}/${file}`),
    );
  }
  assert.ok(readdirSync(`${sharedAssets}/icons`).includes("wifi.svg"));
  assert.ok(readdirSync(`${sharedAssets}/icons`).includes("cpr-device.svg"));
  assert.ok(readdirSync(`${sharedAssets}/icons`).includes("infusion-pump.svg"));
});

test("every mini-program AppIcon has all generated tone variants", () => {
  const source = readFileSync("miniprogram/components/app-icon/app-icon.tsx", "utf8");
  const namesBlock = source.match(/export type AppIconName\s*=([\s\S]*?)export type AppIconTone/)?.[1];
  assert.ok(namesBlock);
  const names = [...namesBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

  for (const tone of ["content", "error", "muted", "on-primary", "primary"]) {
    for (const name of names) {
      assert.equal(existsSync(`${sharedAssets}/icons/variants/${tone}/${name}.svg`), true);
    }
  }
});
