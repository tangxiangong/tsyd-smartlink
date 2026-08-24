export const BLE_DEVICE_FRAME_IDLE_TIMEOUT_MS = 12_000;
export const WIFI_DEVICE_FRAME_IDLE_TIMEOUT_MS = 12_000;

export function isExplicitBleInvalidPin(error: unknown): boolean {
  return error instanceof Error && error.message === "蓝牙配对码错误";
}

export function isExplicitWifiInvalidPin(error: unknown): boolean {
  return error instanceof Error && error.message === "Wi-Fi 配对码错误";
}
