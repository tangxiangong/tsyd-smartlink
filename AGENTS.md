# Repository Guide

## Scope

This repository contains both TSYD SmartLink clients:

- `desktop/`: React, TypeScript, Vite, and Tauri 2.
- `wechat-miniprogram/`: native TypeScript WeChat Mini Program.

The clients are standalone. Do not add build-time imports from the MCC firmware repository. Protocol changes must be implemented and tested in both client surfaces when they affect both transports.

## Desktop commands

```bash
cd desktop
bun install --frozen-lockfile
bun test
bun run check
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
bun run tauri dev
```

The real product is the Tauri window. Browser-only verification is not final UI sign-off.

## WeChat Mini Program commands

```bash
cd wechat-miniprogram
npm install
npm test
```

Use WeChat DevTools with `wechat-miniprogram/` as the project directory for device and UI validation.

## Data rules

- Preserve unknown telemetry as `null` and display it as `--`; do not invent zeros.
- Keep BLE and Wi-Fi protocol behavior compatible with the device firmware.
- Keep shared visual assets synchronized; `wechat-miniprogram/tests/asset-parity.test.ts` verifies parity with `desktop/static/`.
- Never commit credentials, local `.env` files, build output, `node_modules`, or Rust `target` directories.
