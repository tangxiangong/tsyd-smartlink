import assert from "node:assert/strict";
import test from "node:test";
import {
  historyRecordMatchesFilters,
  loadDeviceHistoryPage,
  type HistoryPageSource,
} from "../miniprogram/services/history-page";
import type { HistoricalLogRecord, HistoryFilters } from "../miniprogram/services/types";

const noFilters: HistoryFilters = {
  startDate: "",
  endDate: "",
  level: "all",
};

function record(dateYyyymmdd: number, recordIndex: number, code = 0x0602): HistoricalLogRecord {
  return {
    dateYyyymmdd,
    recordIndex,
    timestampSec: recordIndex,
    level: code === 0x0301 ? "WARN" : "INFO",
    module: code === 0x0301 ? "电池管理" : "系统",
    eventName: code === 0x0301 ? "低电量" : "开机",
    code,
    arg0: 0,
    arg1: 0,
    summary: code === 0x0301 ? "电池电量低" : "设备已开机",
  };
}

test("history pages scan bounded device records and continue with a stable cursor", async () => {
  const dates = [20260824, 20260823];
  const page = await loadDeviceHistoryPage(
    { requestId: 1, cursor: null, filters: noFilters, pageSize: 2, scanSize: 2 },
    {
      isCurrent: () => true,
      requestDay: async (dayIndex) => ({
        totalDays: dates.length,
        valid: dayIndex < dates.length,
        dateYyyymmdd: dates[dayIndex] ?? 0,
        recordCount: 3,
      }),
      requestRecord: async (date, index) => record(date, index),
    },
  );

  assert.deepEqual(page.records.map((item) => item.recordIndex), [2, 1]);
  assert.equal(page.scannedRecords, 2);
  assert.deepEqual(page.nextCursor, {
    dayIndex: 0,
    recordOffset: 2,
    dateYyyymmdd: 20260824,
    snapshotRecordCount: 3,
  });
});

test("wireless list reads a page in bulk and splits at date boundaries", async () => {
  const dates = [20260824, 20260823];
  const ranges: Array<[date: number, high: number, count: number]> = [];
  const source: HistoryPageSource = {
    isCurrent: () => true,
    requestDay: async (index) => ({
      totalDays: dates.length,
      valid: index < dates.length,
      dateYyyymmdd: dates[index] ?? 0,
      recordCount: index === 0 ? 12 : 5,
    }),
    maxBatchRecords: 10,
    stopAfterBatch: false,
    requestRecords: async (date, high, count) => {
      ranges.push([date, high, count]);
      return Array.from({ length: count }, (_, offset) => record(date, high - offset));
    },
  };
  const request = { requestId: 1, cursor: null, filters: noFilters, pageSize: 10, scanSize: 50 };
  const first = await loadDeviceHistoryPage(request, source);
  assert.equal(first.records.length, 10);
  assert.deepEqual(ranges, [[dates[0], 11, 10]]);

  const next = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor }, source);
  assert.deepEqual(next.records.map((item) => item.recordIndex), [1, 0, 4, 3, 2, 1, 0]);
  assert.deepEqual(ranges.slice(1), [[dates[0], 1, 2], [dates[1], 4, 5]]);
  assert.equal(next.nextCursor, null);

  const exported = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor }, {
    ...source,
    stopAfterBatch: true,
  });
  assert.equal(exported.scannedRecords, 2);
  assert.equal(exported.nextCursor?.dayIndex, 1);
});

test("history filters use the stable event catalog fields", () => {
  assert.equal(historyRecordMatchesFilters(record(20260824, 1, 0x0301), {
    ...noFilters,
    startDate: "2026-08-24",
    endDate: "2026-08-24",
    level: "WARN",
    moduleId: 3,
    eventCode: 0x0301,
  }), true);
  assert.equal(historyRecordMatchesFilters(record(20260823, 1, 0x0602), {
    ...noFilters,
    startDate: "2026-08-24",
  }), false);
});



test("a newer history request cancels stale work", async () => {
  await assert.rejects(
    loadDeviceHistoryPage(
      { requestId: 1, cursor: null, filters: noFilters },
      {
        isCurrent: () => false,
        requestDay: async () => ({ totalDays: 0, valid: false, dateYyyymmdd: 0, recordCount: 0 }),
        requestRecord: async () => record(20260824, 0),
      },
    ),
    /新的请求取消/,
  );
});

test("injection pages preserve screen order and their snapshot across RTC rollback and appends", async () => {
  const dates = [20260912, 20260910, 20260912, 0, 20260911];
  const requested: number[] = [];
  const source = {
    isCurrent: () => true,
    requestDay: async (index: number) => ({ totalDays: 1, valid: index === 0, dateYyyymmdd: 0, recordCount: dates.length }),
    requestRecord: async (stream: number, index: number) => {
      assert.equal(stream, 0);
      requested.push(index);
      return { ...record(dates[index], index, 0x0103), profileId: 3 };
    },
  };
  const request = { requestId: 100, profileId: 3, cursor: null, filters: noFilters, pageSize: 2, scanSize: 2 };
  const first = await loadDeviceHistoryPage(request, source);
  assert.deepEqual(first.records.map((r) => r.dateYyyymmdd), [20260911, 0]);
  assert.deepEqual(requested, [4, 3]);
  dates.push(20260913);
  const second = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor }, source);
  const last = await loadDeviceHistoryPage({ ...request, cursor: second.nextCursor }, source);
  assert.deepEqual(requested, [4, 3, 2, 1, 0]);
  assert.deepEqual(second.records.map((r) => r.dateYyyymmdd), [20260912, 20260910]);
  assert.equal(last.records[0].dateYyyymmdd, 20260912);
  assert.equal(last.nextCursor, null);
});

test("date ranges skip entire excluded days without reading their records", async () => {
  for (const [startDate, endDate, expectedDates] of [
    ["2026-08-24", "", [20260825, 20260824]],
    ["", "2026-08-24", [20260824, 20260823]],
    ["2026-08-24", "2026-08-24", [20260824]],
    ["2026-08-26", "", []],
  ] as const) {
    const dates = [20260825, 20260824, 20260823, 0];
    const reads: number[] = [];
    const page = await loadDeviceHistoryPage(
      { requestId: 1, cursor: null, filters: { ...noFilters, startDate, endDate }, pageSize: 50, scanSize: 50 },
      {
        isCurrent: () => true,
        requestDay: async (dayIndex) => ({
          totalDays: dates.length, valid: true,
          dateYyyymmdd: dates[dayIndex]!,
          recordCount: expectedDates.some((date) => date === dates[dayIndex]) ? 1 : 10000,
        }),
        requestRecord: async (date, index) => {
          reads.push(date);
          return record(date, index);
        },
      },
    );
    assert.deepEqual(reads, [...expectedDates]);
    assert.deepEqual(page.records.map((item) => item.dateYyyymmdd), [...expectedDates]);
    assert.equal(page.scannedRecords, expectedDates.length);
    assert.equal(page.nextCursor, null);
  }
});

test("date-only counting sums metadata and never requests log contents", async () => {
  for (const [startDate, endDate, expected] of [
    ["2026-08-24", "", 30000],
    ["", "2026-08-24", 50000],
    ["2026-08-24", "2026-08-24", 20000],
    ["2026-08-26", "", 0],
  ] as const) {
    const days = [
      { dateYyyymmdd: 20260825, recordCount: 10000 },
      { dateYyyymmdd: 20260824, recordCount: 20000 },
      { dateYyyymmdd: 20260823, recordCount: 30000 },
    ];
    const requestedDays: number[] = [];
    const result = await loadDeviceHistoryPage({
      requestId: 1, cursor: null, filters: { ...noFilters, startDate, endDate }, countOnly: true,
    }, {
      isCurrent: () => true,
      requestDay: async (index) => {
        requestedDays.push(index);
        return { ...days[index]!, valid: true, totalDays: days.length };
      },
    });
    assert.equal(result.countedRecords, expected);
    assert.deepEqual(requestedDays, startDate === "2026-08-26" ? [0] : [0, 1, 2]);
    assert.equal(result.scannedRecords, 0);
    assert.deepEqual(result.records, []);
    assert.equal(result.nextCursor, null);
  }
});

test("metadata counting rejects filters requiring record contents", async () => {
  for (const filters of [
    { ...noFilters, level: "WARN" as const },
    { ...noFilters, moduleId: 6 }, { ...noFilters, eventCode: 0x0602 },
  ]) {
    await assert.rejects(loadDeviceHistoryPage({
      requestId: 1, cursor: null, filters, countOnly: true,
    }, {
      isCurrent: () => true,
      requestDay: async () => { throw new Error("must reject before device I/O"); },
      requestRecord: async () => { throw new Error("must reject before device I/O"); },
    }), /目录定位仅支持日期筛选/);
  }
});

test("metadata page jumps read only the requested page, including cross-day jumps", async () => {
  const dates = [20260825, 20260824, 20260823];
  for (const skipRecords of [0, 9995, 10000, 19999, 29990, 30000]) {
    const reads: [number, number][] = [];
    const page = await loadDeviceHistoryPage({
      requestId: 1, cursor: null, profileId: 2,
      filters: { ...noFilters, startDate: "2026-08-23" },
      skipRecords, pageSize: 10, scanSize: 10,
    }, {
      isCurrent: () => true,
      requestDay: async (index) => ({ totalDays: 3, valid: true, dateYyyymmdd: dates[index]!, recordCount: 10000 }),
      requestRecord: async (date, index) => { reads.push([date, index]); return record(date, index); },
    });
    const expected = Array.from({ length: Math.min(10, 30000 - skipRecords) }, (_, i) => {
      const offset = skipRecords + i;
      return [dates[Math.floor(offset / 10000)], 9999 - offset % 10000];
    });
    assert.deepEqual(reads, expected);
    assert.equal(page.scannedRecords, expected.length);
  }
});

test("filter validation rejects impossible calendar dates and inconsistent catalogs before I/O", async () => {
  for (const filters of [
    { ...noFilters, startDate: "2026-02-29" },
    { ...noFilters, endDate: "2026-04-31" },
    { ...noFilters, startDate: "2026-08-25", endDate: "2026-08-24" },
    { ...noFilters, moduleId: 1.5 },
    { ...noFilters, moduleId: 1, eventCode: 0x0301 },
    { ...noFilters, level: "invalid" as "INFO" },
  ]) {
    await assert.rejects(loadDeviceHistoryPage({ requestId: 1, cursor: null, filters }, {
      isCurrent: () => true,
      requestDay: async () => { throw new Error("unexpected device I/O"); },
      requestRecord: async () => { throw new Error("unexpected device I/O"); },
    }), /日志/);
  }
});

test("injection's physical stream is not treated as a calendar bucket", async () => {
  const dates = [20260824, 20260822, 20260825];
  const page = await loadDeviceHistoryPage({
    requestId: 1, cursor: null, profileId: 3,
    filters: { ...noFilters, startDate: "2026-08-24" }, pageSize: 10, scanSize: 10,
  }, {
    isCurrent: () => true,
    requestDay: async () => ({ totalDays: 1, valid: true, dateYyyymmdd: 0, recordCount: 3 }),
    requestRecord: async (_date, index) => ({ ...record(dates[index]!, index), profileId: 3 }),
  });
  assert.deepEqual(page.records.map((item) => item.recordIndex), [2, 0]);
  await assert.rejects(loadDeviceHistoryPage({
    requestId: 2, cursor: null, profileId: 3, filters: noFilters, countOnly: true,
  }, {
    isCurrent: () => true,
    requestDay: async () => { throw new Error("unexpected device I/O"); },
    requestRecord: async () => { throw new Error("unexpected device I/O"); },
  }), /目录计数/);
});

test("injection pages keep screen order and record fields across appends and RTC rollback", async () => {
  const dates = [20260928, 20260926, 20260927, 0, 20260929];
  let count = 4;
  const reads: number[] = [];
  const source = {
    isCurrent: () => true,
    requestDay: async () => ({ totalDays: 1, valid: true, dateYyyymmdd: 0, recordCount: count }),
    requestRecord: async (_date: number, index: number) => {
      reads.push(index);
      return {
        ...record(dates[index]!, index, 0x0103), profileId: 3,
        timestampSec: 36000 + index,
        injection: { rate: 100, vtbd: 5000, total: 120 + index, dose: 0,
          syringeSize: 6, pressureLevel: 0, doseUnit: 0, stage: 0, stageCount: 0, brand: "平安" },
      };
    },
  };
  const request = { requestId: 1, cursor: null, profileId: 3, filters: noFilters, pageSize: 2, scanSize: 2 };
  const first = await loadDeviceHistoryPage(request, source);
  count = 5;
  const second = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor }, source);
  assert.deepEqual(reads, [3, 2, 1, 0]);
  assert.equal(second.nextCursor, null);
  assert.deepEqual([...first.records, ...second.records].map((r) =>
    [r.recordIndex, r.dateYyyymmdd, r.timestampSec, r.injection?.total]), [
    [3, 0, 36003, 123], [2, 20260927, 36002, 122],
    [1, 20260926, 36001, 121], [0, 20260928, 36000, 120],
  ]);
  const refreshed = await loadDeviceHistoryPage(request, source);
  assert.deepEqual(refreshed.records.map((r) => r.recordIndex), [4, 3]);
});

test("metadata traversal stops when superseded without issuing another request", async () => {
  let current = true;
  let requests = 0;
  await assert.rejects(loadDeviceHistoryPage({
    requestId: 1, cursor: null, filters: noFilters, countOnly: true,
  }, {
    isCurrent: () => current,
    requestDay: async () => {
      requests += 1;
      current = false;
      return { totalDays: 100, valid: true, dateYyyymmdd: 20260824, recordCount: 10000 };
    },
    requestRecord: async () => { throw new Error("unexpected record I/O"); },
  }), /取消/);
  assert.equal(requests, 1);
});


test("metadata jumps preserve the existing day snapshot when records are appended", async () => {
  let recordCount = 100;
  const reads: number[] = [];
  const source = {
    isCurrent: () => true,
    requestDay: async () => ({ totalDays: 1, valid: true, dateYyyymmdd: 20260928, recordCount }),
    requestRecord: async (date: number, index: number) => { reads.push(index); return record(date, index); },
  };
  const request = { requestId: 1, cursor: null, profileId: 2, filters: noFilters, pageSize: 10, scanSize: 10 };
  const first = await loadDeviceHistoryPage(request, source);
  recordCount = 105;
  reads.length = 0;
  const third = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor, skipRecords: 10 }, source);
  assert.deepEqual(reads, [79, 78, 77, 76, 75, 74, 73, 72, 71, 70]);
  assert.equal(third.scannedRecords, 10);
  assert.equal(third.nextCursor?.snapshotRecordCount, 100);
});
