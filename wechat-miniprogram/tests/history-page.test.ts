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
