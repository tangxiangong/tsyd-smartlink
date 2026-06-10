#!/usr/bin/env node

import { rmSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);

function cleanMobilePluginApiCopies() {
  const cargoHome = process.env.CARGO_HOME || join(process.env.HOME || "", ".cargo");
  const registrySrc = join(cargoHome, "registry", "src");

  for (const platform of ["android", "ios"]) {
    const find = spawnSync(
      "find",
      [
        registrySrc,
        "-path",
        `*/tauri-plugin-*/${platform}/.tauri/tauri-api`,
        "-type",
        "d",
        "-prune",
      ],
      { encoding: "utf8" },
    );

    if (find.status !== 0 || !find.stdout) {
      continue;
    }

    for (const path of find.stdout.split("\n").filter(Boolean)) {
      try {
        rmSync(path, { force: true, recursive: true });
      } catch {
        // Sandboxed shells may not be allowed to touch Cargo's registry cache.
        // In a normal developer shell this cleanup makes Tauri plugin builds idempotent.
      }
    }
  }
}

const onlyPrintsHelp =
  args.includes("--help") ||
  args.includes("-h") ||
  args.includes("--version") ||
  args.includes("-V");

if (!onlyPrintsHelp && (args[0] === "android" || args[0] === "ios")) {
  cleanMobilePluginApiCopies();
}

const tauri = join(process.cwd(), "node_modules", ".bin", "tauri");
const result = spawnSync(tauri, args, {
  env: process.env,
  stdio: "inherit",
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
