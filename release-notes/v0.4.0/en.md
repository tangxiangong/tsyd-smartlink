## What's New

- Added micro syringe pump support for single-, dual-, and triple-channel models, with Bluetooth and Wi-Fi connections and per-channel monitoring.
- Added animated syringe monitoring with delivery progress, rate, delivered and remaining volumes, and pressure. Parameters follow the device's actual mode, with distinct standby, KVO, Bolus, and quick-purge states.
- Added live alarms, battery and charging indicators, paginated history, and full log export for micro syringe pumps. Valid records remain available even when their date or time is unknown.
- Expanded CPR machine alarm recognition and historical log details, including operating parameters, elapsed time, settings, peripheral states, and fault reasons.
- Retained alarm history for the current connection after alarms clear, the device resets, or you switch pages. Reconnecting starts a new connection alarm history.

## Improvements and Fixes

- Unified device details and history controls. Improved micro syringe pump channel layouts, syringe identification messages, and device icons, and prevented stale data from disconnected channels from remaining visible.
- Improved device identity checks, hotspot address readiness handling, and handshake retries during Wi-Fi setup, with clearer errors for unreachable devices.
- Updated macOS app signing configuration and the local network usage description.
- Removed persistent device discovery and connection error banners from the home page. Connection errors remain available in connection dialogs.
