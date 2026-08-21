import { useMemo, useState } from "react";
import { Text, View } from "@tarojs/components";
import {
  buildStorageUsage,
  formatBytes,
  UNCLASSIFIED_INDEX,
  USAGE_WATERMARK_RATIO,
} from "../../services/log-storage";
import type { LogStorageInfo, LogStorageStatus } from "../../services/types";
import "./log-storage-bar.css";

const MODULE_LABELS = [
  "按压控制",
  "通气控制",
  "电池管理",
  "CO2监测",
  "无线通信",
  "系统",
  "有线手柄",
];

type Props = {
  storage: LogStorageInfo | null;
  status?: LogStorageStatus;
};

function segmentLabel(colorIndex: number): string {
  return colorIndex === UNCLASSIFIED_INDEX ? "未分类" : MODULE_LABELS[colorIndex] ?? "未知模块";
}

/**
 * 设备日志分区占用。上面一条按真实比例表示 Flash 容量，尾部为剩余空间；下面一条把
 * 已用空间拉满全宽表示模块构成——16 MiB 要 29 万条才填满，否则各段在容量条上不足 1 px。
 * 桌面端用悬停气泡显示分段容量，小程序没有 hover，因此改成点击选中分段，
 * 容量与条数显示在条形下方的详情行里。
 */
export function LogStorageBar({ storage, status = "ready" }: Props) {
  const usage = useMemo(() => buildStorageUsage(storage), [storage]);
  const [selected, setSelected] = useState<number | null>(null);

  if (!usage) {
    if (status !== "loading") return null;
    return (
      <View className="storage-usage">
        <View className="storage-usage-head">
          <Text className="storage-usage-title">日志占用</Text>
          <Text className="storage-usage-total">正在读取设备存储…</Text>
        </View>
        <View className="storage-bar storage-bar-loading" />
      </View>
    );
  }

  const active = usage.segments.find((segment) => segment.colorIndex === selected) ?? null;
  const detail = active
    ? `${segmentLabel(active.colorIndex)} · ${formatBytes(active.bytes)} · ${active.records} 条`
    : `剩余可用 ${formatBytes(usage.freeBytes)}`;

  return (
    <View className="storage-usage">
      <View className="storage-usage-head">
        <Text className="storage-usage-title">日志占用</Text>
        <Text className="storage-usage-total">
          {`已使用 ${formatBytes(usage.usedBytes)} / ${formatBytes(usage.capacityBytes)}`}
        </Text>
      </View>

      <View className="storage-bar">
        {usage.segments.map((segment) => (
          <View
            key={segment.colorIndex}
            className={`storage-seg usage-${segment.colorIndex}${
              selected === segment.colorIndex ? " is-active" : ""
            }`}
            style={{ width: `${segment.ratio * 100}%` }}
            onClick={() =>
              setSelected((current) => (current === segment.colorIndex ? null : segment.colorIndex))
            }
          />
        ))}
        <View className="storage-seg storage-free" onClick={() => setSelected(null)} />
        <View className="storage-watermark" style={{ left: `${USAGE_WATERMARK_RATIO * 100}%` }} />
      </View>

      {usage.usedBytes > 0 && (
        <View className="storage-bar storage-bar-composition">
          {usage.segments.map((segment) => (
            <View
              key={segment.colorIndex}
              className={`storage-seg usage-${segment.colorIndex}${
                selected === segment.colorIndex ? " is-active" : ""
              }`}
              style={{ width: `${segment.shareOfUsed * 100}%` }}
              onClick={() =>
                setSelected((current) => (current === segment.colorIndex ? null : segment.colorIndex))
              }
            />
          ))}
        </View>
      )}

      <Text className="storage-detail">{detail}</Text>

      <View className="storage-legend">
        {usage.segments.map((segment) => (
          <View
            key={segment.colorIndex}
            className={`storage-legend-item${selected === segment.colorIndex ? " is-active" : ""}`}
            onClick={() =>
              setSelected((current) => (current === segment.colorIndex ? null : segment.colorIndex))
            }
          >
            <View className={`storage-dot usage-${segment.colorIndex}`} />
            <Text>{segmentLabel(segment.colorIndex)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
