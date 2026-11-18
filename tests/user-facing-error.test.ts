import { describe, expect, test } from "bun:test";
import { rawErrorText, userFacingErrorText } from "../src/lib/user-facing-error";

describe("user-facing error facade", () => {
  test("hides Bluetooth protocol frame names and sequence numbers", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "等待蓝牙响应超时：LogDayRequest seq=7",
      "logHistory",
    );

    expect(visible).toBe("读取设备日志超时，请重试。");
  });

  test("hides operating-system details from Wi-Fi connection errors", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "NetworkManager D-Bus org.freedesktop.NetworkManager error code=18",
      "wifiConnect",
    );

    expect(visible).toBe("Wi-Fi 连接失败，请重新连接。");
  });

  test("uses the operation context instead of an unknown raw error", () => {
    const visible = userFacingErrorText(
      "en",
      new Error("Os { code: 61, kind: ConnectionRefused }"),
      "bluetoothConnect",
    );

    expect(visible).toBe("Bluetooth connection failed. Try connecting again.");
  });

  test("keeps an invalid PIN actionable without exposing the backend text", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "WIFI_PAIRING_INVALID:保存的 WiFi PIN 已失效 code=1",
      "wifiConnect",
    );

    expect(visible).toBe("设备 PIN 错误，请重新输入。");
  });

  test("localizes invalid PIN errors in both desktop locales", () => {
    expect(userFacingErrorText("zh-CN", "PIN_INVALID", "general")).toBe("设备 PIN 错误，请重新输入。");
    expect(userFacingErrorText("en", "PIN_INVALID", "general")).toBe("The device PIN is incorrect. Enter it again.");
  });

  test("keeps a starting Wi-Fi service distinct from an offline device", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "Os { code: 61, message: Connection refused }; 设备 WiFi 服务尚未就绪",
      "wifiConnect",
    );

    expect(visible).toBe("设备已接入 Wi-Fi，但连接服务尚未就绪，请稍后重试。");
  });

  test("keeps missing Bluetooth permission actionable", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "CoreBluetooth not authorized: permission denied code=12",
      "bluetoothScan",
    );

    expect(visible).toBe("SmartLink 没有蓝牙访问权限，请在系统设置中允许后重试。");
  });

  test("does not diagnose router isolation from a legacy unreachable error", () => {
    const visible = userFacingErrorText(
      "zh-CN",
      "电脑无法访问设备，请关闭路由器的访客网络或 AP/客户端隔离",
      "wifiConnect",
    );

    expect(visible).toBe("电脑无法连接设备上报的 Wi-Fi 地址，请确认设备当前的 IP 地址和联网状态。");
  });

  test("keeps raw details available for diagnostic logging only", () => {
    expect(rawErrorText(new Error("LogRecordRequest seq=19"))).toBe(
      "Error: LogRecordRequest seq=19",
    );
  });

  test("never returns raw identifiers for any visible operation context", () => {
    const contexts = [
      "general",
      "bluetoothScan",
      "bluetoothConnect",
      "wifiScan",
      "wifiPresence",
      "wifiNetwork",
      "wifiConnect",
      "batteryRead",
      "logStorage",
      "logHistory",
      "logExport",
      "deviceDisconnect",
      "deviceForget",
      "updateCheck",
      "updateInstall",
    ] as const;
    const visible = contexts.map((context) =>
      userFacingErrorText(
        "zh-CN",
        "LogDayRequest seq=7 error code=18 raw_error=Os(ConnectionRefused)",
        context,
      ));

    expect(visible.every((text) => !/(?:LogDayRequest|seq=|code=|raw_error|ConnectionRefused)/.test(text))).toBe(true);
  });
});


test("serial connection failures retain actionable reasons in both locales", () => {
  for (const [raw, zh, en] of [
    ["连接密码错误或会话已过期", "设备连接密码错误或会话已过期，请确认密码后重新连接。", "The device PIN is incorrect or the session has expired. Check the PIN and reconnect."],
    ["设备类型与选择不一致", "设备类型不匹配，请选择正确的设备类型后重新连接。", "The device type does not match. Select the correct device type and reconnect."],
    ["串口响应超时，请检查设备类型、连接线和端口", "串口响应超时，请检查设备类型、连接线和端口。", "The serial connection timed out. Check the device type, cable, and port."],
  ]) {
    expect(userFacingErrorText("zh-CN", raw, "general")).toBe(zh);
    expect(userFacingErrorText("en", raw, "general")).toBe(en);
  }
  for (const raw of ["蓝牙密码错误", "WiFi 密码错误"]) {
    expect(userFacingErrorText("zh-CN", raw, "general")).toBe("设备 PIN 错误，请重新输入。");
  }
});
