import { useMemo, useState } from "react";
import { Button, Text, View } from "@tarojs/components";
import {
  buildStorageUsage,
  formatBytes,
  UNCLASSIFIED_INDEX,
  USAGE_WATERMARK_RATIO,
} from "../../services/log-storage";
import type { LogStorageInfo, LogStorageStatus } from "../../services/types";
import { IconLabel } from "../icon-label/icon-label";
import "./log-storage-bar.css";

const MODULE_LABELS = [
  "按压控制",
  "通气控制",
  "电池管理",
  "EtCO₂ 监测",
  "无线通信",
  "系统",
  "有线手柄",
];

type Props = {
  storage: LogStorageInfo | null;
  status?: LogStorageStatus;
  error?: string | null;
  onRefresh?: () => void;
  unavailableText?: string;
};

function segmentLabel(colorIndex: number): string {
  return colorIndex === UNCLASSIFIED_INDEX ? "未分类" : MODULE_LABELS[colorIndex] ?? "未知模块";
}

/**
 * 设备日志分区占用。上面一条用统一颜色表示 Flash 总占用，尾部为剩余空间；下面一条把
 * 已用空间拉满全宽并按模块着色——避免用户把模块颜色误读成独立分区容量。
 * 桌面端用悬停气泡显示分段容量，小程序没有 hover，因此改成点击选中分段，
 * 容量与条数显示在条形下方的详情行里。
 */
export function LogStorageBar({
  storage,
  status = "ready",
  error = null,
  onRefresh,
  unavailableText = "设备未提供日志存储信息",
}: Props) {
  const usage = useMemo(() => buildStorageUsage(storage), [storage]);
  const [selected, setSelected] = useState<number | null>(null);

  function headerNote(): string {
    if (status === "loading" && !usage) return "正在读取设备存储…";
    if (status === "failed") return error || "读取日志存储信息失败，请重试。";
    if (!usage) return unavailableText;
    return `已使用 ${formatBytes(usage.usedBytes)} / ${formatBytes(usage.capacityBytes)}`;
  }

  const head = (
    <View className="storage-usage-head">
      <Text className="storage-usage-title">日志占用</Text>
      <View className="storage-usage-actions">
        <Text className={status === "failed" ? "storage-usage-total is-failed" : "storage-usage-total"}>
          {headerNote()}
        </Text>
        {onRefresh && (
          <Button
            className="storage-refresh"
            size="mini"
            aria-label={status === "loading" ? "正在刷新日志占用" : "刷新日志占用"}
            disabled={status === "loading"}
            onClick={onRefresh}
          >
            <IconLabel
              icon="refresh"
              label="刷新"
              tone={status === "loading" ? "muted" : "primary"}
              className="storage-refresh-visual"
              iconClassName={status === "loading" ? "storage-refresh-icon is-spinning" : "storage-refresh-icon"}
              labelClassName="storage-refresh-label"
            />
          </Button>
        )}
      </View>
    </View>
  );

  // 面板在任何状态下都渲染：失败或设备未提供信息时若整块消失，就和"这个版本没有这个
  // 功能"无法区分，用户也没有重试入口。
  if (!usage) {
    return (
      <View className="storage-usage">
        {head}
        <View className={status === "loading" ? "storage-bar storage-bar-loading" : "storage-bar"} />
      </View>
    );
  }

  const active = usage.segments.find((segment) => segment.colorIndex === selected) ?? null;
  const detail = active
    ? `${segmentLabel(active.colorIndex)} · ${formatBytes(active.bytes)} · ${active.records} 条`
    : null;

  return (
    <View className="storage-usage">
      {head}

      <View className="storage-bar">
        {usage.usedBytes > 0 && (
          <View
            className="storage-seg storage-total-used"
            style={{ width: `${usage.usedRatio * 100}%` }}
          />
        )}
        <View className="storage-seg storage-free">
          <Text className="storage-free-value">{formatBytes(usage.freeBytes)}</Text>
        </View>
        <View className="storage-watermark" style={{ left: `${USAGE_WATERMARK_RATIO * 100}%` }} />
      </View>

      {usage.usedBytes > 0 && (
        <>
          <Text className="storage-composition-title">占用构成</Text>
          <View className="storage-bar-composition">
            {usage.segments.map((segment) => (
              <View
                key={segment.colorIndex}
                className="storage-composition-hit"
                role="button"
                aria-label={`查看${segmentLabel(segment.colorIndex)}占用详情`}
                style={{ flexGrow: segment.shareOfUsed }}
                onClick={() =>
                  setSelected((current) => (current === segment.colorIndex ? null : segment.colorIndex))
                }
              >
                <View className={`storage-composition-swatch usage-${segment.colorIndex}${
                  selected === segment.colorIndex ? " is-active" : ""
                }`} />
              </View>
            ))}
          </View>
        </>
      )}

      {detail && <Text className="storage-detail">{detail}</Text>}

      <View className="storage-legend">
        {usage.segments.map((segment) => (
          <View
            key={segment.colorIndex}
            className="storage-legend-item"
          >
            <View className={`storage-dot usage-${segment.colorIndex}`} />
            <Text>{segmentLabel(segment.colorIndex)}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}
