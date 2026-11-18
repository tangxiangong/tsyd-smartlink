# Repository Guide

## Product scope

This repository contains two standalone TSYD SmartLink clients:

- Repository root: NSH mixed desktop client. Rust is organized in the root Cargo workspace and TSX uses NSH.
- `wechat-miniprogram/`: Taro 4, React, TypeScript, and WeChat Mini Program.

Use Bun for JavaScript dependency management and scripts in both clients. Keep the
clients build-time independent: do not import source files across the desktop `src/` or `crates/` and
`wechat-miniprogram/`, and do not add build-time imports from the MCC firmware
repository.

## Source of truth

The root desktop app is the product and device-protocol baseline for the mini program.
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

### Desktop

- Root `App.tsx`, `nsh.json` and `Cargo.toml`: mixed entry and workspace.
- `crates/smartlink-core/`: device sessions, BLE, TCP, serial and onboarding.
- `crates/smartlink-protocol/`: framing, checksums and record decoding.
- `crates/smartlink-storage/`: keyring, trust records, diagnostics and exports.
- `crates/smartlink-native/`: Rust UI and the exports used by the TSX entry.
- `src/`: TSX views, presentation state, design controls and TypeScript tests in `tests/`.
- `shared/assets/`: canonical assets imported directly by both clients.

### WeChat Mini Program

- `wechat-miniprogram/config/`: Taro build configuration.
- `wechat-miniprogram/miniprogram/pages/`: React pages.
- `wechat-miniprogram/miniprogram/components/`: React presentation components.
- `wechat-miniprogram/miniprogram/protocol/`: generic device, CPR, and Wi-Fi
  envelope codecs ported from the current desktop Rust implementation.
- `wechat-miniprogram/miniprogram/transports/`: WeChat BLE and TCP adapters.
- `wechat-miniprogram/miniprogram/state/`: multi-device application state.
- `wechat-miniprogram/miniprogram/services/`: orchestration and encrypted trusted
  device storage.
- `wechat-miniprogram/tests/`: Bun protocol, runtime, storage, and asset tests.
- `wechat-miniprogram/dist/`: generated Taro output; never commit it.

## Commands

### Desktop

```bash
bun install --frozen-lockfile
bun test ./tests
bun run check
bun run build
cargo test --workspace --locked
nsh run
```

`nsh package --target macos`, `--target windows`, or `--target linux` builds on its matching OS.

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

## Credential rules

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
  `.swc`, Rust `target`, or other generated build output.
- Preserve unrelated user changes in a dirty worktree.
