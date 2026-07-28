# Repository Guide

## Product scope

This repository contains two standalone TSYD SmartLink clients:

- `desktop/`: React, TypeScript, Vite, Tailwind CSS, and Tauri 2.
- `wechat-miniprogram/`: Taro 4, React, TypeScript, and WeChat Mini Program.

Use Bun for JavaScript dependency management and scripts in both clients. Keep the
clients build-time independent: do not import source files across `desktop/` and
`wechat-miniprogram/`, and do not add build-time imports from the MCC firmware
repository.

## Source of truth

`desktop/` is the only product and device-protocol baseline for the mini program.
In particular:

- Use `desktop/src/` for current information architecture, UI behavior, state
  semantics, and device-module behavior.
- Use `desktop/src-tauri/src/device_protocol.rs`,
  `cpr_protocol.rs`, `desktop_ble.rs`, `desktop_wifi.rs`, and
  `wifi_envelope.rs` for current wire behavior.
- Do not use the removed native mini-program pages, services, tests, or their
  historical protocol assumptions as references.
- During a desktop-to-mini migration, do not modify `desktop/` unless the user
  explicitly requests a desktop or shared protocol change.
- When an actual protocol change affects both products, implement and test it in
  both clients.

## Repository map

### Desktop

- `desktop/src/lib/components/`: application pages and shared UI.
- `desktop/src/lib/device-kernel/`: sessions, events, and device abstraction.
- `desktop/src/lib/device-modules/`: profile-specific reducers and presentation.
- `desktop/src-tauri/src/`: BLE, Wi-Fi, protocol, credential, and Tauri back end.
- `desktop/static/`: canonical shared visual assets.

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
cd desktop
bun install --frozen-lockfile
bun test
bun run check
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
bun run tauri dev
```

The shipped desktop product is the Tauri window. Browser-only verification is not
final UI sign-off.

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
- Platform adaptations are allowed where Tauri and WeChat capabilities differ,
  but protocol meaning and displayed device state must stay consistent.
- Keep shared visual assets byte-for-byte synchronized with `desktop/static/`.
  `wechat-miniprogram/tests/asset-parity.test.ts` enforces parity.

## Repository hygiene

- Commit the appropriate Bun lockfile and use frozen installs in validation.
- Never commit credentials, local `.env` files, `node_modules`, Taro `dist`,
  `.swc`, Rust `target`, or other generated build output.
- Preserve unrelated user changes in a dirty worktree.
