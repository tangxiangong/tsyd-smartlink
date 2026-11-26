## Release notes

- Added infusion pump connection and monitoring, including operating status, infusion data, current alarms, and device history logs.
- Estimate battery level from the voltage reported by the device, with improved charging status, unknown battery values, and log timestamps.
- Improved LAN discovery, trusted-device reconnection, and stream health checks. Display the model and optional factory number reported by the device.
- Improved alarm notifications across pages, distinguishing persistent alarms from transient notifications and supporting repeated alarm reminders.
- Refined device onboarding, Wi-Fi provisioning, and log filters. Fixed Windows theme updates when the system theme changes.
- Release notes now follow the selected Chinese or English language, including cumulative changes when upgrading across versions.

## Upgrade notes

- Update CPR machine and infusion pump firmware together with SmartLink to support the new device information format with separate model and optional factory-number fields.
- Infusion pump firmware must use the 11-byte status format containing battery voltage. The former 10-byte battery-percentage format is not supported.
- Battery percentage is estimated from voltage and is for reference only.

## Full Changelog

https://github.com/tangxiangong/tsyd-smartlink/compare/v0.2.4...v0.3.0
