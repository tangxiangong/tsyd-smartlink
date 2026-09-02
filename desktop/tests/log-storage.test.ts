import { describe, expect, test } from "bun:test";
import {
  buildStorageUsage,
  formatBytes,
  LOG_MODULE_COUNT,
  storageSegmentColor,
  UNCLASSIFIED_INDEX,
} from "../src/lib/log-storage";
import type { LogStorageInfo } from "../src/lib/types";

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

describe("device log storage usage", () => {
  test("splits used space by module and keeps the remainder free", () => {
    const usage = buildStorageUsage(storage(300, [100, 0, 50, 0, 0, 150, 0]));

    expect(usage).not.toBeNull();
    expect(usage!.usedBytes).toBe(300 * 56);
    expect(usage!.freeBytes).toBe(16 * 1024 * 1024 - 300 * 56);
    expect(usage!.segments.map((segment) => segment.colorIndex)).toEqual([0, 2, 5]);
    expect(usage!.segments[0].bytes).toBe(100 * 56);
    expect(usage!.segments.reduce((sum, segment) => sum + segment.bytes, 0)).toBe(usage!.usedBytes);
  });

  test("uses the infusion pump 8 MiB and 32-byte binary slot contract with two modules", () => {
    const usage = buildStorageUsage({
      ...storage(30, [12, 18]),
      capacityBytes: 8 * 1024 * 1024,
      recordSlotSize: 32,
    });

    expect(usage!.capacityBytes).toBe(8 * 1024 * 1024);
    expect(usage!.usedBytes).toBe(30 * 32);
    expect(usage!.freeBytes).toBe(8 * 1024 * 1024 - 30 * 32);
    expect(usage!.segments.map(({ colorIndex, records }) => [colorIndex, records])).toEqual([
      [0, 12],
      [1, 18],
    ]);
  });

  test("normalizes segment shares against the used space, not the capacity", () => {
    const usage = buildStorageUsage(storage(300, [100, 0, 50, 0, 0, 150, 0]));

    // 300 条 × 56 B 在 16 MiB 上不到 0.1%，容量条上看不见，占比条必须填满。
    expect(usage!.segments.map((segment) => segment.shareOfUsed)).toEqual([
      100 / 300,
      50 / 300,
      150 / 300,
    ]);
    expect(usage!.segments.reduce((sum, segment) => sum + segment.shareOfUsed, 0)).toBeCloseTo(1);
    expect(usage!.segments[0].ratio).toBeLessThan(0.001);
  });

  test("reports records without a sidecar as unclassified", () => {
    const usage = buildStorageUsage(storage(300, [100, 0, 0, 0, 0, 0, 0]));

    const last = usage!.segments[usage!.segments.length - 1];
    expect(last.colorIndex).toBe(UNCLASSIFIED_INDEX);
    expect(last.records).toBe(200);
    expect(last.bytes).toBe(200 * 56);
  });

  test("clamps incoherent sidecars to the authoritative record total", () => {
    const usage = buildStorageUsage(storage(120, [100, 100, 0, 0, 0, 0, 0]));

    expect(usage!.segments).toHaveLength(2);
    expect(usage!.segments[0].records).toBe(100);
    expect(usage!.segments[1].records).toBe(20);
    expect(usage!.segments.reduce((sum, segment) => sum + segment.bytes, 0)).toBe(usage!.usedBytes);
  });

  test("an empty flash has no segments but still reports capacity", () => {
    const usage = buildStorageUsage(storage(0, new Array(LOG_MODULE_COUNT).fill(0)));

    expect(usage!.segments).toHaveLength(0);
    expect(usage!.usedBytes).toBe(0);
    expect(usage!.freeBytes).toBe(16 * 1024 * 1024);
    expect(usage!.usedRatio).toBe(0);
  });

  test("unknown capacity, slot size, or missing storage yields no usage", () => {
    expect(buildStorageUsage(null)).toBeNull();
    expect(buildStorageUsage({ ...storage(10, [10, 0, 0, 0, 0, 0, 0]), capacityBytes: 0 })).toBeNull();
    expect(buildStorageUsage({ ...storage(10, [10, 0, 0, 0, 0, 0, 0]), recordSlotSize: 0 })).toBeNull();
  });

  test("tolerates a short module list from an unexpected payload", () => {
    const usage = buildStorageUsage(storage(30, [10]));

    expect(usage!.segments.map((segment) => segment.records)).toEqual([10, 20]);
  });

  test("formats byte counts by magnitude", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(56 * 100)).toBe("5.5 KiB");
    expect(formatBytes(16 * 1024 * 1024)).toBe("16.00 MiB");
  });

  test("uses the same stable color variable for composition segments and legend swatches", () => {
    expect(Array.from({ length: LOG_MODULE_COUNT + 1 }, (_, index) => storageSegmentColor(index)))
      .toEqual(Array.from({ length: LOG_MODULE_COUNT + 1 }, (_, index) => `var(--usage-${index})`));
  });

  test("keeps tiny sparse modules in firmware order with their own legend colors", () => {
    const usage = buildStorageUsage(storage(3946, [30, 4, 0, 1, 30, 3300, 0]));

    // 模拟现场截图：通气 4 条、CO2 1 条都远小于系统日志，但不能被合并或改色。
    expect(usage!.segments.map(({ colorIndex, records }) => [colorIndex, records])).toEqual([
      [0, 30],
      [1, 4],
      [3, 1],
      [4, 30],
      [5, 3300],
      [UNCLASSIFIED_INDEX, 581],
    ]);
    expect(usage!.segments.map((segment) => storageSegmentColor(segment.colorIndex))).toEqual([
      "var(--usage-0)",
      "var(--usage-1)",
      "var(--usage-3)",
      "var(--usage-4)",
      "var(--usage-5)",
      "var(--usage-7)",
    ]);
  });
});
