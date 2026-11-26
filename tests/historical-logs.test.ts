import { describe, expect, test } from "bun:test";
import {
  countMatchingHistoryRecords,
  formatLogTimestamp,
  historicalLogToMachineLog,
  historyFiltersActive,
  historyCountSource,
  historyPageStart,
  loadMatchingHistoryPage,
} from "../src/lib/historical-logs";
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

describe("stored history display", () => {
  test("keeps injection events visible with unknown RTC fields", () => {
    const record = {
      dateYyyymmdd: 0, recordIndex: 0, timestampSec: 0xffffffff,
      level: "INFO" as const, module: "通道 C", eventName: "开始输液",
      code: 0x0303, arg0: 1, arg1: 4, summary: "开始输液；手动；体重模式",
    };
    expect(historicalLogToMachineLog(record, 3)).toMatchObject({
      date: "--", time: "--", event: "开始输液", module: "通道 C",
    });
    expect(historicalLogToMachineLog({ ...record, dateYyyymmdd: 20260911 }, 3).date).toBe("2026-09-11");
    expect(historicalLogToMachineLog({ ...record, timestampSec: 0 }, 3).time).toBe("00:00:00");
  });
  test("formats the date and time shown in the log list", () => {
    expect(formatLogTimestamp(storedLog)).toBe("2026-08-22 10:00:00");
    expect(formatLogTimestamp({ date: "--", time: "10:00:00" })).toBe("10:00:00");
  });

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

  test("formats profile two timestamps as seconds within the device day", () => {
    const log = historicalLogToMachineLog({
      dateYyyymmdd: 20260901,
      recordIndex: 3,
      timestampSec: 13 * 3600 + 7 * 60 + 9,
      level: "INFO",
      module: "输液操作",
      eventName: "开始输注",
      code: 0x0105,
      arg0: 0,
      arg1: 0,
      summary: "输液泵操作：开始输注",
    }, 2);

    expect(log.time).toBe("13:07:09");
    expect(historicalLogToMachineLog({
      dateYyyymmdd: 20260901,
      recordIndex: 4,
      timestampSec: 0,
      level: "INFO",
      module: "输液操作",
      eventName: "开机",
      code: 0x0101,
      arg0: 0,
      arg1: 0,
      summary: "输液泵操作：开机",
    }, 2).time).toBe("00:00:00");
  });

  test("preserves pump time when its stored calendar was unavailable", () => {
    const record = {
      dateYyyymmdd: 0, recordIndex: 1, timestampSec: 9898,
      level: "WARN" as const, module: "输液报警", eventName: "长时间未操作",
      code: 0x0214, arg0: 0, arg1: 0, summary: "设备报警：长时间未操作",
    };
    const log = historicalLogToMachineLog(record, 2);
    expect(log.date).toBe("--");
    expect(formatLogTimestamp(log)).toBe("02:44:58");
    expect(historicalLogToMachineLog({ ...record, timestampSec: 0 }, 2).time).toBe("00:00:00");
    for (const timestampSec of [-1, 86_400, NaN, 1.5]) {
      expect(historicalLogToMachineLog({ ...record, timestampSec }, 2).time).toBe("--");
    }
    expect(historicalLogToMachineLog(record, 1).time).toBe("--");
  });

});

describe("filtered history pagination", () => {
  test("detects date and severity filters", () => {
    expect(historyFiltersActive({ startDate: "", endDate: "", level: "all" })).toBe(false);
    expect(historyFiltersActive({ startDate: "", endDate: "", level: "WARN" })).toBe(true);
  });

  test("fills a visible page across sparse device chunks and counts all matches", async () => {
    const chunks = new Map<number, { logs: MachineLog[]; nextCursor: { dayIndex: number; recordOffset: number } | null }>([
      [0, { logs: [storedLog], nextCursor: { dayIndex: 0, recordOffset: 10 } }],
      [10, { logs: [storedLog, storedLog], nextCursor: null }],
    ]);
    const load = async (cursor: { dayIndex: number; recordOffset: number } | null) =>
      chunks.get(cursor?.recordOffset ?? 0)!;

    const page = await loadMatchingHistoryPage(null, 3, load);
    expect(page.logs).toHaveLength(3);
    expect(page.nextCursor).toBeNull();
    await expect(countMatchingHistoryRecords(load)).resolves.toBe(3);
  });
});

test("metadata count returns the device total without loading record pages", async () => {
  let requests = 0;
  const count = await countMatchingHistoryRecords(async (cursor) => {
    requests += 1;
    expect(cursor).toBeNull();
    return { logs: [], nextCursor: null, countedRecords: 30000 };
  });
  expect(count).toBe(30000);
  expect(requests).toBe(1);
  await expect(countMatchingHistoryRecords(async () => ({
    logs: [], nextCursor: null, countedRecords: 0,
  }))).resolves.toBe(0);
});

test("content-filter counts continue after the displayed page without rereading it", async () => {
  const nextCursor = { dayIndex: 0, recordOffset: 10 };
  const count = await countMatchingHistoryRecords(async (cursor) => {
    expect(cursor).toEqual(nextCursor);
    return { logs: [storedLog], nextCursor: null };
  }, { logs: [storedLog, storedLog], nextCursor });
  expect(count).toBe(3);
  expect(await countMatchingHistoryRecords(async () => {
    throw new Error("a complete first page must not be read again");
  }, { logs: [storedLog], nextCursor: null })).toBe(1);
});

test("counting uses only aggregates actually exposed by each firmware", () => {
  const filters = { startDate: "", endDate: "", level: "all" as const };
  const cases = [
    [filters, 1, "days"],
    [{ ...filters, startDate: "2026-09-28" }, 2, "days"],
    [{ ...filters, moduleId: 1 }, 2, "modules"],
    [{ ...filters, moduleId: 1, startDate: "2026-09-28" }, 2, "records"],
    [{ ...filters, eventCode: 0x0101 }, 2, "records"],
    [{ ...filters, level: "WARN" }, 1, "records"],
    [filters, 3, "records"],
  ] as const;
  for (const [filter, profile, expected] of cases) {
    expect(historyCountSource(filter, profile)).toBe(expected);
  }
});


test("page jumps select an earlier cached snapshot across gaps", () => {
  const second = { dayIndex: 0, recordOffset: 10, dateYyyymmdd: 20260928, snapshotRecordCount: 100 };
  const sixth = { ...second, recordOffset: 50 };
  const cursors = [null, second, undefined, undefined, undefined, sixth];
  expect(historyPageStart(cursors, 3, 10)).toEqual({ cursor: second, skipRecords: 20 });
  expect(historyPageStart(cursors, 6, 10)).toEqual({ cursor: sixth, skipRecords: 10 });
  expect(() => historyPageStart([null, null], 3, 10)).toThrow();
});
