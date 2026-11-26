import { describe, expect, test } from "bun:test";
import {
  beginSessionClose,
  resolveSessionDisconnectMessage,
} from "../src/lib/session-close";

describe("session closing intent", () => {
  test("keeps the explicit device reason for the immediate disconnect", () => {
    const pending = beginSessionClose("设备已关机", 1_000);

    expect(resolveSessionDisconnectMessage(pending, "连接已中断", 2_999))
      .toBe("设备已关机");
  });

  test("does not reuse a cancelled intent for a later disconnect", () => {
    const pending = beginSessionClose("设备 WiFi 已关闭", 1_000);

    expect(resolveSessionDisconnectMessage(pending, "连接已中断", 3_001))
      .toBe("连接已中断");
  });
});
