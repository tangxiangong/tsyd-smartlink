import assert from "node:assert/strict";
import test from "node:test";
import { userFacingErrorText } from "../miniprogram/services/user-facing-error";

test("known pairing failures retain actionable product wording", () => {
  assert.equal(
    userFacingErrorText(new Error("WIFI_PAIRING_INVALID:Wi-Fi 配对码错误"), "wifiConnect"),
    "设备 PIN 错误，请重新输入。",
  );
  assert.equal(
    userFacingErrorText(new Error("蓝牙配对失败次数过多，请 30 秒后重试"), "bluetoothConnect"),
    "配对尝试次数过多，请 30 秒后重试。",
  );
});

test("raw protocol and operating-system text never reaches fallback UI", () => {
  const visible = userFacingErrorText(
    new Error("NSPOSIXErrorDomain Code=61 Connection refused payload=deadbeef"),
    "wifiConnect",
  );
  assert.equal(visible, "设备当前不可连接，请确认设备已开机且位于可用连接范围内。");
  assert.doesNotMatch(visible, /NSPOSIX|payload|deadbeef/);
});

test("context-specific timeout messages explain the failed stage", () => {
  assert.equal(
    userFacingErrorText(new Error("等待设备历史日志响应超时"), "logHistory"),
    "读取设备日志超时，请重试。",
  );
  assert.equal(
    userFacingErrorText(new Error("等待电池响应 timeout"), "batteryRead"),
    "读取电池详情超时，请重试。",
  );
});

test("log export fallback describes exporting instead of copying", () => {
  assert.equal(
    userFacingErrorText(new Error("unexpected"), "logExport"),
    "导出日志失败，请重试。",
  );
});

test("malformed device payloads never surface protocol identifiers", () => {
  const visible = userFacingErrorText(new Error("invalid-payload"), "general");
  assert.equal(visible, "设备数据格式无效，已忽略本次数据。");
  assert.doesNotMatch(visible, /invalid-payload/i);
});

test("disconnect and export failures preserve their operation stage", () => {
  assert.equal(
    userFacingErrorText(new Error("unexpected"), "deviceDisconnect"),
    "无法断开设备，请重试。",
  );
  assert.equal(
    userFacingErrorText(new Error("disk full"), "logExport"),
    "存储空间不足，无法导出日志。",
  );
});

test("link loss is not reduced to a generic operation failure", () => {
  assert.equal(
    userFacingErrorText(new Error("Wi-Fi 连接已中断：socket closed"), "general"),
    "设备连接已中断，请重新连接。",
  );
});


test("LAN address failures retain their actual reason instead of the generic scan error", async () => {
  const { LanUnavailableError } = await import("../miniprogram/services/lan-discovery");
  const reason = "无法获取当前网络信息，请确认手机已连接 Wi-Fi 后重试";
  assert.equal(userFacingErrorText(new LanUnavailableError(reason), "wifiScan"), reason);
});
