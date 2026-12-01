import { describe, expect, test } from "bun:test";
import { reduceWifiConnectionState } from "../src/lib/wifi-connection-state";

describe("reduceWifiConnectionState", () => {
  test("a recoverable bad telemetry frame does not mark the session failed", () => {
    expect(reduceWifiConnectionState("connected", {
      connectionId: "current",
      state: "warning",
      endpoint: "192.168.4.1:18080",
      message: "无法解码 WiFi 实时数据帧",
    })).toBe("connected");
  });

  test("a closing notice keeps the session until the transport disconnects", () => {
    expect(reduceWifiConnectionState("connected", {
      connectionId: "current",
      state: "closing",
      endpoint: "192.168.4.1:18080",
      message: "设备 WiFi 已关闭",
      reason: "wifiDisabled",
    })).toBe("connected");
  });

  test("a healthy connection event after a warning remains connected", () => {
    const afterWarning = reduceWifiConnectionState("connected", {
      connectionId: "current",
      state: "warning",
      endpoint: "192.168.4.1:18080",
      message: "无法解码 WiFi 状态帧",
    });

    expect(reduceWifiConnectionState(afterWarning, {
      connectionId: "current",
      state: "connected",
      endpoint: "192.168.4.1:18080",
      message: null,
    })).toBe("connected");
  });

  test("a fatal socket error still marks the session failed", () => {
    expect(reduceWifiConnectionState("connected", {
      connectionId: "current",
      state: "error",
      endpoint: "192.168.4.1:18080",
      message: "WiFi 连接已中断",
    })).toBe("failed");
  });
});
