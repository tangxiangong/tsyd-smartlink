import assert from "node:assert/strict";
import test from "node:test";
import {
  historyRecordMatchesFilters,
  loadDeviceHistoryPage,
} from "../miniprogram/services/history-page";
import type { HistoricalLogRecord, HistoryFilters } from "../miniprogram/services/types";

const noFilters: HistoryFilters = {
  query: "",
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

test("history filters use the stable event catalog fields", () => {
  assert.equal(historyRecordMatchesFilters(record(20260824, 1, 0x0301), {
    ...noFilters,
    query: "低电量",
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

test("history keyword search includes the localized level", () => {
  const warning = {
    ...record(20260824, 1, 0x0301),
    timestampSec: 37_230,
  };
  assert.equal(historyRecordMatchesFilters(warning, {
    ...noFilters,
    query: "警告",
  }), true);
});

test("history keyword search includes device time", () => {
  const warning = {
    ...record(20260824, 1, 0x0301),
    timestampSec: 37_230,
  };
  assert.equal(historyRecordMatchesFilters(warning, {
    ...noFilters,
    query: "10:20:30",
  }), true);
});

test("history keyword search includes verification", () => {
  const warning = record(20260824, 1, 0x0301);
  assert.equal(historyRecordMatchesFilters(warning, {
    ...noFilters,
    query: "已校验",
  }), true);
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

test("injection pages preserve physical order and their snapshot across RTC rollback and appends", async () => {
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
  assert.deepEqual(first.records.map((r) => r.dateYyyymmdd), [20260912, 20260910]);
  assert.deepEqual(requested, [0, 1]);
  dates.push(20260913);
  const second = await loadDeviceHistoryPage({ ...request, cursor: first.nextCursor }, source);
  const last = await loadDeviceHistoryPage({ ...request, cursor: second.nextCursor }, source);
  assert.deepEqual(requested, [0, 1, 2, 3, 4]);
  assert.deepEqual(second.records.map((r) => r.dateYyyymmdd), [20260912, 0]);
  assert.equal(last.records[0].dateYyyymmdd, 20260911);
  assert.equal(last.nextCursor, null);
});
