import { describe, expect, test } from "bun:test";
import { localizeCprLog } from "../src/lib/cpr-log-i18n";
import { historicalLogToMachineLog, machineLogMatchesKeyword } from "../src/lib/historical-logs";
import type { MachineLog } from "../src/lib/types";

const storedLog: MachineLog = {
  id: "stored-20260822-1",
  date: "2026-08-22",
  time: "10:00:00",
  level: "INFO",
  module: "系统",
  event: "开机",
  summary: "设备已开机",
  integrity: "已校验",
  deviceEvent: { code: 0x0602, arg0: 0, arg1: 0 },
};

describe("stored history keyword filtering", () => {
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
      summary: "低电量",
    });

    expect(log).toMatchObject({
      id: "stored-20260723-17",
      date: "2026-07-23",
      level: "WARN",
      integrity: "已校验",
      deviceEvent: { code: 0x0301, arg0: 24, arg1: 0 },
    });
  });

  test("matches the Chinese fields shown in the interface", () => {
    expect(machineLogMatchesKeyword(localizeCprLog(storedLog, "zh-CN"), "设备已开机")).toBe(true);
  });

  test("matches the English fields shown after localization", () => {
    const localized = localizeCprLog(storedLog, "en");

    expect(machineLogMatchesKeyword(localized, "powered on")).toBe(true);
    expect(machineLogMatchesKeyword(localized, "system")).toBe(true);
    expect(machineLogMatchesKeyword(localized, "设备已开机")).toBe(false);
  });
});
