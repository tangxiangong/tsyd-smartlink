# Repository Guide

## Product scope

This repository contains two standalone TSYD SmartLink clients:

- Repository root: NSH mixed native client for macOS, Windows, Linux, iOS, and Android. Rust is organized in the root Cargo workspace and TSX uses NSH.
- `wechat-miniprogram/`: Taro 4, React, TypeScript, and WeChat Mini Program.

Use Bun for JavaScript dependency management and scripts in both clients. Keep the
clients build-time independent: do not import source files across the native client’s `src/` or `crates/` and
`wechat-miniprogram/`, and do not add build-time imports from the MCC firmware
repository.

## Source of truth

The root native app is the product and device-protocol baseline for the mini program.
In particular:

- Use `src/` for current information architecture, UI behavior, state
  semantics, and device-module behavior.
- Use `crates/smartlink-protocol/src/` and
  the transport code in `crates/smartlink-core/src/` for current wire behavior.
- Do not use the removed native mini-program pages, services, tests, or their
  historical protocol assumptions as references.
- During a desktop-to-mini migration, keep changes in the mini program unless the user explicitly requests a desktop or shared protocol change.
- When an actual protocol change affects both products, implement and test it in
  both clients.

## Repository map

### NSH native client

- Root `App.tsx`, `nsh.json` and `Cargo.toml`: mixed entry and workspace.
- `crates/smartlink-core/`: device sessions, BLE, TCP, serial and onboarding.
- `crates/smartlink-protocol/`: framing, checksums and record decoding.
- `crates/smartlink-storage/`: keyring, trust records, diagnostics and exports.
- `crates/smartlink-native/`: Rust UI and the exports used by the TSX entry.
- `src/desktop.tsx` and `src/mobile/app.tsx`: desktop and phone shells selected by `App.tsx`. Shared views, state and controls live in `src/`. Root Bun tests live in `tests/`.
- `scripts/android/`: APK packaging, platform permissions and Java bridge.
- `shared/assets/`: canonical assets imported directly by both clients.

### WeChat Mini Program

- `wechat-miniprogram/config/`: Taro build configuration.
- `wechat-miniprogram/miniprogram/pages/`: React pages.
- `wechat-miniprogram/miniprogram/components/`: React presentation components.
- `wechat-miniprogram/miniprogram/protocol/`: generic device frames, CPR, infusion pump, syringe pump and Wi-Fi envelope codecs.
- `wechat-miniprogram/miniprogram/workspace/`: device screens and log views.
- `wechat-miniprogram/miniprogram/transports/`: WeChat BLE and TCP adapters.
- `wechat-miniprogram/miniprogram/state/`: multi-device application state.
- `wechat-miniprogram/miniprogram/services/`: orchestration and encrypted trusted
  device storage.
- `wechat-miniprogram/tests/`: Bun protocol, runtime, storage, and asset tests.
- `wechat-miniprogram/dist/`: generated Taro output; never commit it.

## Commands

Run relevant tests before committing. Without a commit request, run tests only when explicitly requested.

### NSH native client

```bash
bun install --frozen-lockfile
bun test ./tests
bun run check
bun run build
cargo test --workspace --locked
nsh run
```

`nsh package --target macos`, `--target windows`, or `--target linux` builds on its matching OS.

Build Android with `bun run package:android` to include the Java bridge and permissions. Build iOS on macOS with `bun run package:ios`. See the `Justfile` for simulator and emulator launch commands.

### Native updates and distribution

- Stable `vX.Y.Z` releases build desktop installers and a signed Android APK. Android checks the stable manifest and opens the APK download link. Distribution uses GitHub Release and COS.
- Signed `.nshpkg` OTA updates deliver TSX and bundled resources to an installed host. Use the **NSH OTA** workflow with a higher revision for the same host version. Changes to Rust exports, platform bridges or host configuration require a new host release.
- Both workflows use the existing `COS_SECRET_ID` and `COS_SECRET_KEY`. Keep the Android keystore, OTA signing credentials and manifest signing key out of Git. See [README.md](README.md#原生客户端发布与-ota) for setup and release steps.

### WeChat Mini Program

```bash
cd wechat-miniprogram
bun install --frozen-lockfile
bun test
bun run check
bun run build:weapp
bun run dev:weapp
```

Open `wechat-miniprogram/` in WeChat DevTools; `project.config.json` points to
`dist/`. Final BLE, Wi-Fi provisioning, encrypted-storage, background/foreground,
and UI validation must run on a real supported WeChat device.

## Protocol and data rules

- Preserve unknown telemetry as `null` and display it as `--`; never invent zero.
- Keep the generic device frame, CPR profile, sequence handling, CRC, timeout,
  retry, BLE chunking, and Wi-Fi `TSL1` envelope compatible with desktop and the
  device firmware.
- Authenticate BLE before Hello, matching the desktop connection flow.
- Keep multi-device sessions and BLE/Wi-Fi behavior aligned with the desktop
  device kernel.
- Reject malformed or unsupported status, log, history, and profile payloads
  instead of guessing.
- Add or update golden-vector tests whenever wire behavior changes.

## WeChat credential rules

- Store trusted-device PINs only with asynchronous `wx.setStorage` and
  `wx.getStorage`, with `encrypt: true` on both calls.
- Never place real pairing PINs in synchronous storage, plaintext files, logs,
  fixtures, error messages, or committed source. Synthetic protocol test vectors
  are allowed.
- Encrypted storage requires WeChat base library 2.21.3 or newer.
- If a stored PIN is invalid or authentication fails, delete that PIN and require
  the user to pair again.

## UI and asset rules

- Port desktop information architecture and behavior into a mobile layout; do not
  recreate screens from the obsolete native mini program.
- Platform adaptations are allowed where NSH and WeChat capabilities differ,
  but protocol meaning and displayed device state must stay consistent.
- Import visual assets from `shared/assets/`.
  `wechat-miniprogram/tests/asset-parity.test.ts` verifies the shared source path.

## Repository hygiene

- Commit the appropriate Bun lockfile and use frozen installs in validation.
- Never commit credentials, local `.env` files, `node_modules`, Taro `dist`,
  `.swc`, NSH `.nsh/`, Rust `target`, or other generated build output.
- Preserve unrelated user changes in a dirty worktree.
