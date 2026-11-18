import type { LogStorageInfo } from "./types";

/** 规范日志模块目录的条目数，与固件 `LOG_LFS_MODULE_COUNT` 一致。 */
export const LOG_MODULE_COUNT = 7;

/** 固件把 LittleFS 占用压在这条水位线以内，超过就开始删除最旧的日期文件。 */
export const USAGE_WATERMARK_RATIO = 0.75;

/** 未分类段在配色与图例里的下标，排在 7 个模块之后。 */
export const UNCLASSIFIED_INDEX = LOG_MODULE_COUNT;

/** 容量构成条与图例共用同一个 CSS 色值入口，防止模块颜色映射发生偏移。 */
export function storageSegmentColor(colorIndex: number): string {
  const normalized = Number.isInteger(colorIndex)
    ? Math.min(Math.max(colorIndex, 0), UNCLASSIFIED_INDEX)
    : UNCLASSIFIED_INDEX;
  return `var(--usage-${normalized})`;
}

export type UsageSegment = {
  /** 配色与图例下标：`0..LOG_MODULE_COUNT` 为模块，`UNCLASSIFIED_INDEX` 为未分类。 */
  colorIndex: number;
  records: number;
  bytes: number;
  /** 占整块芯片容量的比例，用作容量条的段宽度。 */
  ratio: number;
  /** 占已用空间的比例，用作占比条的段宽度；各段之和恒为 1。 */
  shareOfUsed: number;
};

export type StorageUsage = {
  capacityBytes: number;
  usedBytes: number;
  freeBytes: number;
  usedRatio: number;
  segments: UsageSegment[];
};

const KIB = 1024;
const MIB = 1024 * 1024;

/** 按量级呈现字节数，规则与 macOS 存储条一致：小数位随量级递减。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "--";
  if (bytes < KIB) return `${Math.round(bytes)} B`;
  if (bytes < MIB) return `${(bytes / KIB).toFixed(1)} KiB`;
  return `${(bytes / MIB).toFixed(2)} MiB`;
}

/**
 * 由设备上报的原始条数构造分段占用。
 *
 * 设备只给出 `totalRecords`（来自日期文件大小）和 `moduleRecords`（来自每个日期文件旁
 * 的计数边表），字节换算、未分类余量和占比都在这里算完。容量或槽长未知时返回 `null`，
 * 界面据此不渲染容量条。
 */
export function buildStorageUsage(info: LogStorageInfo | null): StorageUsage | null {
  if (!info) return null;
  const capacityBytes = info.capacityBytes;
  const slot = info.recordSlotSize;
  if (!(capacityBytes > 0) || !(slot > 0)) return null;

  // 边表可能损坏而让各模块之和超过日期文件推出的总条数。总条数是权威值，因此按模块
  // 顺序在总条数的预算内取用，保证各段之和恰好等于已用量。
  let remaining = Math.max(0, info.totalRecords);
  const segments: UsageSegment[] = [];
  for (let index = 0; index < LOG_MODULE_COUNT; index += 1) {
    const reported = Math.max(0, info.moduleRecords[index] ?? 0);
    const records = Math.min(reported, remaining);
    remaining -= records;
    if (records === 0) continue;
    segments.push(usageSegment(index, records, slot, capacityBytes));
  }
  if (remaining > 0) {
    segments.push(usageSegment(UNCLASSIFIED_INDEX, remaining, slot, capacityBytes));
  }

  // 16 MiB 要 29 万条才填满，所以设备用了几天时各段在容量条上还不足 1 px。
  // 占比条按各段之和归一，让模块分布在任何占用水平下都读得出来。
  const segmentsTotal = segments.reduce((sum, segment) => sum + segment.bytes, 0);
  for (const segment of segments) {
    segment.shareOfUsed = segmentsTotal > 0 ? segment.bytes / segmentsTotal : 0;
  }

  const usedBytes = Math.min(Math.max(0, info.totalRecords) * slot, capacityBytes);
  return {
    capacityBytes,
    usedBytes,
    freeBytes: capacityBytes - usedBytes,
    usedRatio: usedBytes / capacityBytes,
    segments,
  };
}

function usageSegment(
  colorIndex: number,
  records: number,
  slot: number,
  capacityBytes: number,
): UsageSegment {
  const bytes = Math.min(records * slot, capacityBytes);
  // shareOfUsed 需要所有分段都算完才能归一，先占位。
  return { colorIndex, records, bytes, ratio: bytes / capacityBytes, shareOfUsed: 0 };
}
