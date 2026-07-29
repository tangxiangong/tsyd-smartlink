import { describe, expect, test } from "bun:test";
import { historicalLogToMachineLog } from "../src/lib/historical-logs";

describe("historicalLogToMachineLog", () => {
  test("keeps the device day and marks verified flash records", () => {
    const log = historicalLogToMachineLog({
      dateYyyymmdd: 20260723,
      recordIndex: 17,
      timestampSec: 1784736000,
      level: "WARN",
      module: "电池管理",
      eventName: "低电量",
      code: 0x0301,
      arg0: 24,
      arg1: 0,
      summary: "低电量: 参数0=0x0018, 参数1=0x0000",
    });

    expect(log).toMatchObject({
      id: "stored-20260723-17",
      date: "2026-07-23",
      level: "WARN",
      integrity: "已校验",
      deviceEvent: {
        code: 0x0301,
        arg0: 24,
        arg1: 0,
      },
    });
  });
});
