import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const sharedAssets = "../shared/assets";

test("clients use the workspace’s shared UI assets and desktop package icons", () => {
  assert.equal(existsSync("miniprogram/assets"), false);
  const desktopConfig = JSON.parse(readFileSync("../nsh.json", "utf8"));
  for (const platform of ["macos", "windows", "linux"]) {
    assert.ok(desktopConfig.icon[platform].startsWith("./assets/icons/"));
    assert.ok(existsSync(`../${desktopConfig.icon[platform]}`));
  }
  for (const file of ["brand-logo.png", "logo.png", "icon.png"]) {
    assert.ok(existsSync(`${sharedAssets}/${file}`));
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
