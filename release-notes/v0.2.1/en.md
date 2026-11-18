## Important notice

- This update unifies the application's credential-storage identifier. Existing Bluetooth and Wi-Fi pairing information is not migrated automatically. Previously paired devices require their PIN to be entered again to complete pairing.

## Changes

- Expanded log export with CSV, TXT, and XLSX support and more complete device and audit fields.
- Added background tasks for long log exports, with progress, estimated time remaining, pause, resume, and cancellation.
- Export tasks can continue across page changes or temporary connection interruptions, reducing repeated exports and lost progress.
- Improved the log-filter interface and status feedback for keyword, date, level, module, and event filters.
- Fixed pagination of filtered historical logs so matching entries can be collected across device data pages and page counts are displayed accurately.
- Unified device-information pages, bringing device versions, battery status, cycle counts, and capacity information together.
- Simplified device-workspace headings to use the device name or alias as the sole title.
- Fixed trusted-device identity matching on the local network. Trusted devices now appear correctly in the device list, with their model or alias taking priority over raw IP addresses.
- Improved Windows network-capability detection to avoid command-prompt windows and provide clearer messages when Bluetooth or Wi-Fi interfaces are unavailable.
- Standardized log terminology such as EtCO₂ and CO₂ and refined the refresh icon.

## Full Changelog

https://github.com/tangxiangong/tsyd-smartlink/compare/v0.2.0...v0.2.1
