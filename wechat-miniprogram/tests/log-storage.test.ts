import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStorageUsage,
  formatBytes,
  LOG_MODULE_COUNT,
  UNCLASSIFIED_INDEX,
} from "../miniprogram/services/log-storage";
import type { LogStorageInfo } from "../miniprogram/services/types";

function storage(totalRecords: number, moduleRecords: number[]): LogStorageInfo {
  return {
    online: true,
    mounted: true,
    hadWriteError: false,
    capacityBytes: 16 * 1024 * 1024,
    totalRecords,
    recordSlotSize: 56,
    totalDays: 3,
    moduleRecords,
  };
}

test("splits used space by module and keeps the remainder free", () => {
  const usage = buildStorageUsage(storage(300, [100, 0, 50, 0, 0, 150, 0]));

  assert.ok(usage);
  assert.equal(usage.usedBytes, 300 * 56);
  assert.equal(usage.freeBytes, 16 * 1024 * 1024 - 300 * 56);
  assert.deepEqual(
    usage.segments.map((segment) => segment.colorIndex),
    [0, 2, 5],
  );
  assert.equal(usage.segments[0].bytes, 100 * 56);
  assert.equal(
    usage.segments.reduce((sum, segment) => sum + segment.bytes, 0),
    usage.usedBytes,
  );
});

test("uses the infusion pump 8 MiB and 32-byte binary slot contract with two modules", () => {
  const usage = buildStorageUsage({
    ...storage(30, [12, 18]),
    capacityBytes: 8 * 1024 * 1024,
    recordSlotSize: 32,
  });

  assert.ok(usage);
  assert.equal(usage.capacityBytes, 8 * 1024 * 1024);
  assert.equal(usage.usedBytes, 30 * 32);
  assert.equal(usage.freeBytes, 8 * 1024 * 1024 - 30 * 32);
  assert.deepEqual(usage.segments.map(({ colorIndex, records }) => [colorIndex, records]), [
    [0, 12],
    [1, 18],
  ]);
});

test("normalizes segment shares against the used space, not the capacity", () => {
  const usage = buildStorageUsage(storage(300, [100, 0, 50, 0, 0, 150, 0]));

  // 300 条 × 56 B 在 16 MiB 上不到 0.1%，容量条上看不见，占比条必须填满。
  assert.ok(usage);
  assert.deepEqual(
    usage.segments.map((segment) => segment.shareOfUsed),
    [100 / 300, 50 / 300, 150 / 300],
  );
  assert.ok(
    Math.abs(usage.segments.reduce((sum, segment) => sum + segment.shareOfUsed, 0) - 1) < 1e-9,
  );
  assert.ok(usage.segments[0].ratio < 0.001);
});

test("reports records without a sidecar as unclassified", () => {
  const usage = buildStorageUsage(storage(300, [100, 0, 0, 0, 0, 0, 0]));

  assert.ok(usage);
  const last = usage.segments[usage.segments.length - 1];
  assert.equal(last.colorIndex, UNCLASSIFIED_INDEX);
  assert.equal(last.records, 200);
  assert.equal(last.bytes, 200 * 56);
});

test("clamps incoherent sidecars to the authoritative record total", () => {
  const usage = buildStorageUsage(storage(120, [100, 100, 0, 0, 0, 0, 0]));

  assert.ok(usage);
  assert.equal(usage.segments.length, 2);
  assert.equal(usage.segments[0].records, 100);
  assert.equal(usage.segments[1].records, 20);
  assert.equal(
    usage.segments.reduce((sum, segment) => sum + segment.bytes, 0),
    usage.usedBytes,
  );
});

test("an empty flash has no segments but still reports capacity", () => {
  const usage = buildStorageUsage(storage(0, new Array(LOG_MODULE_COUNT).fill(0)));

  assert.ok(usage);
  assert.equal(usage.segments.length, 0);
  assert.equal(usage.usedBytes, 0);
  assert.equal(usage.freeBytes, 16 * 1024 * 1024);
  assert.equal(usage.usedRatio, 0);
});

test("unknown capacity, slot size, or missing storage yields no usage", () => {
  assert.equal(buildStorageUsage(null), null);
  assert.equal(
    buildStorageUsage({ ...storage(10, [10, 0, 0, 0, 0, 0, 0]), capacityBytes: 0 }),
    null,
  );
  assert.equal(
    buildStorageUsage({ ...storage(10, [10, 0, 0, 0, 0, 0, 0]), recordSlotSize: 0 }),
    null,
  );
});

test("tolerates a short module list from an unexpected payload", () => {
  const usage = buildStorageUsage(storage(30, [10]));

  assert.ok(usage);
  assert.deepEqual(
    usage.segments.map((segment) => segment.records),
    [10, 20],
  );
});

test("formats byte counts by magnitude", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(56 * 100), "5.5 KiB");
  assert.equal(formatBytes(16 * 1024 * 1024), "16.00 MiB");
});
