import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LOG_PAGE_SIZE,
  historyTotalPages,
  machineLogMatchesFilters,
  paginateLogs,
  paginationItems,
} from "../miniprogram/services/log-view";
import type { MachineLog } from "../miniprogram/services/types";

const logs = Array.from({ length: 25 }, (_, index) => index + 1);

test("device history exposes its total page count from storage records", () => {
  assert.equal(historyTotalPages(0), 1);
  assert.equal(historyTotalPages(10), 1);
  assert.equal(historyTotalPages(11), 2);
  assert.equal(historyTotalPages(101), 11);
});

test("pagination slices stable ten-record pages", () => {
  const first = paginateLogs(logs, 1);
  assert.equal(first.pageSize, DEFAULT_LOG_PAGE_SIZE);
  assert.deepEqual(first.items, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(
    { page: first.page, totalPages: first.totalPages, start: first.startIndex, end: first.endIndex },
    { page: 1, totalPages: 3, start: 1, end: 10 },
  );

  const last = paginateLogs(logs, 3);
  assert.deepEqual(last.items, [21, 22, 23, 24, 25]);
  assert.deepEqual({ start: last.startIndex, end: last.endIndex }, { start: 21, end: 25 });
});

test("pagination clamps requested pages into range", () => {
  assert.equal(paginateLogs(logs, 0).page, 1);
  assert.equal(paginateLogs(logs, -4).page, 1);
  assert.equal(paginateLogs(logs, 99).page, 3);
  assert.equal(paginateLogs(logs, Number.NaN).page, 1);
});

test("pagination reports an empty range for no results", () => {
  const page = paginateLogs([], 2);
  assert.deepEqual(page.items, []);
  assert.deepEqual(
    { page: page.page, totalPages: page.totalPages, start: page.startIndex, end: page.endIndex },
    { page: 1, totalPages: 1, start: 0, end: 0 },
  );
});

test("pagination guards against unusable page sizes", () => {
  assert.equal(paginateLogs(logs, 1, 0).pageSize, 1);
  assert.equal(paginateLogs(logs, 1, 7.6).pageSize, 7);
  assert.equal(paginateLogs(logs, 1, Number.NaN).pageSize, DEFAULT_LOG_PAGE_SIZE);
});

test("navigation stays condensed for long histories", () => {
  assert.deepEqual(paginationItems(1, 1), [1]);
  assert.deepEqual(paginationItems(3, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(paginationItems(1, 12), [1, 2, 3, 4, 5, "ellipsis-end", 12]);
  assert.deepEqual(paginationItems(7, 12), [1, "ellipsis-start", 6, 7, 8, "ellipsis-end", 12]);
  assert.deepEqual(paginationItems(12, 12), [1, "ellipsis-start", 8, 9, 10, 11, 12]);
});

const storedWarning: MachineLog = {
  id: "stored-20260824-1",
  date: "2026-08-24",
  time: "10:20:30",
  level: "WARN",
  module: "电池管理",
  event: "低电量",
  summary: "电池电量低",
  integrity: "已校验",
  source: "stored",
  deviceEvent: { code: 0x0301, arg0: 24, arg1: 0 },
};

test("machine log filters compare module and event IDs instead of display labels", () => {
  assert.equal(machineLogMatchesFilters(storedWarning, {
    query: "",
    startDate: "",
    endDate: "",
    level: "all",
    moduleId: 3,
    eventCode: 0x0301,
  }), true);
});

test("machine log keyword search includes the localized level", () => {
  assert.equal(machineLogMatchesFilters(storedWarning, {
    query: "警告",
    startDate: "",
    endDate: "",
    level: "all",
  }), true);
});

test("machine log keyword search includes the displayed time", () => {
  assert.equal(machineLogMatchesFilters(storedWarning, {
    query: "10:20:30",
    startDate: "",
    endDate: "",
    level: "all",
  }), true);
});
