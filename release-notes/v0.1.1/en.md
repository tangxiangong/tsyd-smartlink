TSYD SmartLink Desktop 0.1.1 improves device identification, release notes, and connection-status feedback.

## Improvements

- Correctly identifies TS-3003E Bluetooth advertisements and prioritizes the device's current advertised name to avoid model-name errors caused by the macOS Bluetooth cache.
- Release notes remain available when the installed version is already current. Background checks no longer close an update window opened manually.
- Added progress and failure feedback when disconnecting devices, with a clearer distinction between connected and discoverable trusted devices.
- Improved update-package publishing reliability, retaining detached signatures and release notes and automatically falling back when the COS acceleration endpoint is unavailable.

## Full Changelog

https://github.com/tangxiangong/tsyd-smartlink/compare/v0.1.0...v0.1.1
