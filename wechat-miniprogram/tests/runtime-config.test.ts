import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

test("Taro React is the mini-program runtime and desktop remains the declared baseline", () => {
  const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
  const readme = readFileSync("README.md", "utf8");
  assert.equal(packageJson.dependencies["@tarojs/react"], "4.2.1");
  assert.equal(packageJson.dependencies.react, "18.3.1");
  assert.match(packageJson.packageManager, /^bun@/);
  assert.match(readme, /desktop/i);
  assert.match(readme, /Taro 4/);
});

test("app routes expose desktop information architecture through React pages", () => {
  const appConfig = readFileSync("miniprogram/app.config.ts", "utf8");
  for (const route of ["overview", "device", "logs", "settings"]) {
    assert.match(appConfig, new RegExp(`pages/${route}/${route}`));
  }
  const source = globSync("miniprogram/pages/**/*.tsx")
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  for (const label of ["设备", "日志", "关键监护指标", "辅助传感器"]) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /className="workspace-alias">\{session\.profile\.alias\}<\/Text>/);
  assert.doesNotMatch(source, /心肺复苏机监护/);
});

test("every page chrome mounts the global resumable export overlay", () => {
  const chrome = readFileSync("miniprogram/components/app-chrome/app-chrome.tsx", "utf8");
  const overlay = readFileSync(
    "miniprogram/components/log-export-overlay/log-export-overlay.tsx",
    "utf8",
  );
  assert.match(chrome, /<LogExportOverlay\s*\/>/);
  assert.match(overlay, /logExportTask\.subscribe/);
  assert.match(overlay, /最小化导出面板/);
  assert.match(overlay, /展开导出面板/);
});

test("migration has no native page templates or stale legacy protocol service", () => {
  assert.deepEqual(globSync("miniprogram/pages/**/*.{wxml,wxss,json}"), []);
  assert.equal(globSync("miniprogram/services/ble-protocol.ts").length, 0);
});

test("runtime code avoids deprecated aggregate system information APIs", () => {
  const files = globSync("miniprogram/**/*.{ts,tsx}");
  const offenders = files.filter((file) =>
    /\bgetSystemInfo(?:Sync)?\b/.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(offenders, []);
});

test("runtime code avoids TextEncoder and TextDecoder unavailable on some devices", () => {
  const files = globSync("miniprogram/**/*.{ts,tsx}");
  const offenders = files.filter((file) =>
    /\bText(?:En|De)coder\b/.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(offenders, []);
});

test("protocol UI preserves unknown data instead of inventing zero", () => {
  const protocol = readFileSync("miniprogram/protocol/cpr-protocol.ts", "utf8");
  const device = readFileSync("miniprogram/pages/device/device.tsx", "utf8");
  assert.match(protocol, /batteryPercent: battery === 0xff \? null/);
  assert.match(protocol, /chargeState/);
  assert.match(device, /return "--"/);
});

test("pairing PIN never uses plaintext or synchronous storage", () => {
  const source = readFileSync("miniprogram/services/trusted-device-store.ts", "utf8");
  assert.match(source, /encrypt:\s*true/);
  assert.equal(/setStorageSync|getStorageSync/.test(source), false);
});
