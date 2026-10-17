## Added

- Introduce support for TS-3003 series CPR machines, including BLE / Wi-Fi connections, device information, real-time monitoring, trends, and alarms.
- Add CPR device history queries and exports covering operating parameters, alarms, fault causes, and handle events. Match the device's alarm types and warning and fault levels. Clear current alarms after a reset while retaining alarm history for the current connection.
- Add Usage Time to the CPR machine's Device tab, showing today's treatment runtime, daily runtime for the past seven days, and lifetime runtime based on the device's date. Support reading over BLE / Wi-Fi and manual refresh. This feature requires usage statistics from the device firmware.

## Improved

- Unify action button sizes and alignment.
- Simplify repeated operating state and battery descriptions on the CPR monitoring page.

## Fixed

- Fix Wi-Fi connections remaining shown as online after the connection fails, and improve disconnect state updates.
- Correct infusion pump heater setpoints and measured temperatures, including compatibility with existing firmware temperature encoding. Display `--` when the sensor is disconnected or the reading is outside the valid range.
- Fix a large blank area at the bottom of the monitoring page.
