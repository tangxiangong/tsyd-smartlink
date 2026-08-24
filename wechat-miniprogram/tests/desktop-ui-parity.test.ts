import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import test from "node:test";

const overviewPath = fileURLToPath(
  new URL("../miniprogram/pages/overview/overview.tsx", import.meta.url),
);
const miniProgramRoot = fileURLToPath(new URL("../miniprogram/", import.meta.url));

test("home keeps Bluetooth and Wi-Fi records in one trusted-device section", async () => {
  const source = await readFile(overviewPath, "utf8");

  assert.equal(source.match(/className="device-section trusted-section"/g)?.length, 1);
  assert.match(source, /trustedAvailability\.map/);
  assert.match(source, /wifiPresence\.map/);
  assert.doesNotMatch(source, /已配网 Wi-?Fi 设备/);
});

test("LAN discovery stays separate from the two new-device provisioning methods", async () => {
  const source = await readFile(overviewPath, "utf8");
  const lanSection = source.indexOf('className="lan-device-section soft-surface"');
  const divider = source.indexOf('className="connection-divider"');
  const methodGrid = source.indexOf('className="method-grid"');

  assert.ok(lanSection >= 0);
  assert.ok(divider > lanSection);
  assert.ok(methodGrid > divider);
  assert.match(source, /\["softap", "热点"\]/);
  assert.match(source, /\["ble", "BLE"\]/);
  assert.doesNotMatch(source, /\["lan", "局域网"\]/);
});

test("mini-program source spells user-facing Wi-Fi consistently", async () => {
  const paths = await sourceFiles(miniProgramRoot);
  const violations: string[] = [];

  for (const path of paths) {
    if ((await readFile(path, "utf8")).includes("WiFi")) violations.push(path);
  }

  assert.deepEqual(violations, []);
});

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
    }),
  );
  return paths.flat();
}
