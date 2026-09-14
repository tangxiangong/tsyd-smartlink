import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const iconRoot = resolve(root, "shared/assets/icons");
const names = [
  "arrow",
  "bluetooth",
  "chevron-left",
  "clipboard-list",
  "close",
  "cpr-device",
  "device",
  "devices",
  "disconnect",
  "file-down",
  "info",
  "infusion-pump",
  "injection-pump",
  "language",
  "moon",
  "plus",
  "refresh",
  "search",
  "sun",
  "system",
  "trash",
  "update",
  "wifi",
];
const tones = {
  content: "#122426",
  error: "#c0271a",
  muted: "#74898d",
  "on-primary": "#ffffff",
  primary: "#0e827d",
};

for (const [tone, color] of Object.entries(tones)) {
  const output = resolve(iconRoot, "variants", tone);
  mkdirSync(output, { recursive: true });
  for (const name of names) {
    const source = readFileSync(resolve(iconRoot, `${name}.svg`), "utf8");
    const svg = source
      .replace(/stroke="[^"]+"/g, `stroke="${color}"`)
      .replace(/fill="(?!none)[^"]+"/g, `fill="${color}"`);
    writeFileSync(resolve(output, `${name}.svg`), svg);
  }
}
