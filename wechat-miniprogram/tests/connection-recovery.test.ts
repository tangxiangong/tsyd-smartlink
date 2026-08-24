import assert from "node:assert/strict";
import test from "node:test";
import {
  BLE_DEVICE_FRAME_IDLE_TIMEOUT_MS as BLE_IDLE_TIMEOUT,
  WIFI_DEVICE_FRAME_IDLE_TIMEOUT_MS as WIFI_IDLE_TIMEOUT,
  isExplicitWifiInvalidPin,
} from "../miniprogram/services/connection-recovery";

test("log queries cannot race the transport idle watchdog", () => {
  const completeBleLogRetryWindow = 4_000 * 2;
  assert.ok(BLE_IDLE_TIMEOUT > completeBleLogRetryWindow);
  assert.ok(WIFI_IDLE_TIMEOUT > 4_000);
});

test("only an explicit wrong WiFi PIN clears stored trust", () => {
  assert.equal(isExplicitWifiInvalidPin(new Error("Wi-Fi 配对码错误")), true);
  assert.equal(isExplicitWifiInvalidPin(new Error("Wi-Fi 配对失败次数过多，请 30 秒后重试")), false);
  assert.equal(isExplicitWifiInvalidPin(new Error("设备要求先完成 Wi-Fi 配对认证")), false);
  assert.equal(isExplicitWifiInvalidPin(new Error("Wi-Fi 连接超时")), false);
});
