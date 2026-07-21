import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import test from "node:test";

test("app skyline renderer options only use accepted project fields", () => {
  const appJson = JSON.parse(readFileSync("miniprogram/app.json", "utf8"));
  const skylineOptions = appJson.rendererOptions?.skyline ?? {};

  assert.equal("tagNameStyleIsolation" in skylineOptions, false);
});

test("runtime code avoids deprecated getSystemInfo APIs", () => {
  const files = globSync("miniprogram/**/*.ts");
  const offenders = files.filter((file) => readFileSync(file, "utf8").includes("getSystemInfo"));

  assert.deepEqual(offenders, []);
});

test("pages do not use skyline virtual list mode for whole-page scrolling", () => {
  const files = globSync("miniprogram/pages/**/*.wxml");
  const offenders = files.filter((file) => readFileSync(file, "utf8").includes('type="list"'));

  assert.deepEqual(offenders, []);
});

test("skyline wxss avoids unsupported mask and repeat grid syntax", () => {
  const files = globSync("miniprogram/**/*.wxss");
  const offenders = files.filter((file) => {
    const source = readFileSync(file, "utf8");
    return source.includes("-webkit-mask") || source.includes("mask-size") || source.includes("repeat(");
  });

  assert.deepEqual(offenders, []);
});

test("mobile pages keep desktop console information architecture labels", () => {
  const files = globSync("miniprogram/pages/**/*.wxml");
  const source = files.map((file) => readFileSync(file, "utf8")).join("\n");

  assert.equal(/BLE TELEMETRY|LIVE MONITOR|EVENT LOG|PREFERENCES/.test(source), false);
});

test("top and bottom chrome mirror desktop console assets", () => {
  const navigationBar = readFileSync("miniprogram/components/navigation-bar/navigation-bar.wxml", "utf8");
  const tabBar = readFileSync("miniprogram/components/tab-bar/tab-bar.wxml", "utf8");
  const tabBarStyle = readFileSync("miniprogram/components/tab-bar/tab-bar.wxss", "utf8");
  const tabShellRule = cssRule(tabBarStyle, ".tab-shell");
  const tabItemRule = cssRule(tabBarStyle, ".tab-item");

  assert.match(navigationBar, /\/assets\/brand-logo\.png/);
  assert.match(tabBar, /\/assets\/icons\/\{\{item\.icon\}\}\.svg/);
  assert.match(tabShellRule, /display: flex/);
  assert.match(tabShellRule, /flex-direction: row/);
  assert.match(tabItemRule, /width: 25%/);
  assert.match(tabItemRule, /flex-direction: column/);
});

function cssRule(source: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return source.match(new RegExp(`${escapedSelector}\\s*\\{[^}]+\\}`))?.[0] ?? "";
}
