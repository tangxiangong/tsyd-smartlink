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
});
