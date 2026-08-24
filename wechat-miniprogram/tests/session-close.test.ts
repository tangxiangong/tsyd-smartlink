import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  activeTransportClose,
  beginTransportClose,
} from "../miniprogram/transports/session-close";

describe("transport closing intent", () => {
  test("keeps the device reason through the physical disconnect window", () => {
    const pending = beginTransportClose("设备 Wi-Fi 已关闭", "wifiDisabled", 1_000);

    assert.deepEqual(activeTransportClose(pending, 2_999), pending);
  });

  test("expires a cancelled closing intent before a later unrelated disconnect", () => {
    const pending = beginTransportClose("设备蓝牙已关闭", "bluetoothDisabled", 1_000);

    assert.equal(activeTransportClose(pending, 3_001), null);
  });
});
