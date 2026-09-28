import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { logModuleLabel } from "$lib/cpr-log-i18n";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { useI18n } from "$lib/i18n-react";
import {
  buildStorageUsage,
  formatBytes,
  storageSegmentColor,
  UNCLASSIFIED_INDEX,
  USAGE_WATERMARK_RATIO,
  type UsageSegment,
} from "$lib/log-storage";
import { softSurface } from "$lib/ui";
import type { LogStorageInfo } from "$lib/types";
import { userFacingErrorText } from "$lib/user-facing-error";
import LogRefreshButton from "./LogRefreshButton";

type Props = {
  storage: LogStorageInfo | null;
  status?: LogStorageStatus;
  error?: string | null;
  onRefresh?: () => void;
  profileId?: number;
};

/**
 * 设备日志分区占用。上面一条只用统一颜色表示总已用空间，尾部为剩余空间；下面一条把
 * 已用空间拉满全宽并按模块着色——16 MiB 要 29 万条才填满，否则模块段不足 1 px。
 *
 * 面板在任何状态下都渲染：读取失败、设备未提供存储信息、旧固件不认识查询帧时，都要留下
 * 可见的说明和重试入口，否则"读取失败"和"这个版本没有这个功能"在界面上无法区分。
 */
export default function LogStorageBar({ storage, status = "ready", error = null, onRefresh, profileId = 1 }: Props) {
  const { locale, t } = useI18n();
  const usage = useMemo(() => buildStorageUsage(storage), [storage]);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState<number | null>(null);
  const compositionSegments = usage?.segments ?? [];
  const activeSegment = compositionSegments.find(
    (segment) => segment.colorIndex === activeSegmentIndex,
  );

  const segmentLabel = (colorIndex: number) =>
    colorIndex === UNCLASSIFIED_INDEX
      ? t("logs.storageUnclassified")
      : profileId === 2
        ? (["输液操作", "输液报警"][colorIndex] ?? t("logs.storageUnclassified"))
        : logModuleLabel(colorIndex + 1, locale);

  const segmentTip = (segment: UsageSegment) =>
    t("logs.storageSegmentTip", {
      label: segmentLabel(segment.colorIndex),
      size: formatBytes(segment.bytes),
      count: segment.records,
    });

  const segmentColorStyle = (colorIndex: number) => ({
    "--storage-segment-color": storageSegmentColor(colorIndex),
  }) as CSSProperties;

  const summary = usage
    ? t("logs.storageUsed", {
        used: formatBytes(usage.usedBytes),
        total: formatBytes(usage.capacityBytes),
      })
    : null;

  function headerNote() {
    if (status === "loading" && !usage) {
      return <span className="text-xs text-base-content/50">{t("logs.storageLoading")}</span>;
    }
    if (status === "failed") {
      return (
        <span className="text-xs text-warning">
          {error ? userFacingErrorText(locale, error, "logStorage") : t("logs.storageFailed")}
        </span>
      );
    }
    if (!usage) {
      return <span className="text-xs text-base-content/50">{t("logs.storageUnavailable")}</span>;
    }
    return <span className="text-xs font-semibold tabular-nums text-base-content/70">{summary}</span>;
  }

  return (
    <section
      className={`grid gap-2 p-3.5 sm:p-4 ${softSurface}`}
      aria-label={t("logs.storageTitle")}
      aria-busy={status === "loading"}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-base-content/60">{t("logs.storageTitle")}</span>
        <div className="flex items-center gap-3">
          <span role="status">{headerNote()}</span>
          {onRefresh && (
            <LogRefreshButton
              loading={status === "loading"}
              onClick={onRefresh}
            />
          )}
        </div>
      </div>

      {usage ? (
        <>
          <div className="storage-bar" role="img" aria-label={summary ?? t("logs.storageTitle")}>
            {profileId !== 3 && usage.usedBytes > 0 && (
              <div
                className="storage-seg storage-total-used"
                style={{ width: `${usage.usedRatio * 100}%` }}
              />
            )}
            <div
              className="storage-seg storage-free"
              data-tip={t("logs.storageFreeTip", {
                free: formatBytes(usage.freeBytes),
              })}
            >
              <span className="text-xs tabular-nums text-base-content/50">
                {formatBytes(usage.freeBytes)}
              </span>
            </div>
            <div
              className="storage-watermark"
              style={{ left: `${USAGE_WATERMARK_RATIO * 100}%` }}
              data-tip={t("logs.storageWatermarkTip", {
                percent: Math.round(USAGE_WATERMARK_RATIO * 100),
              })}
            />
          </div>

          {profileId !== 3 && usage.usedBytes > 0 && (
            <>
              <span className="text-xs text-base-content/50">{t("logs.storageComposition")}</span>
              <div
                className="storage-bar storage-bar-composition"
                role="group"
                aria-label={t("logs.storageComposition")}
                onPointerLeave={() => setActiveSegmentIndex(null)}
                onKeyDown={(event) => { if (event.key === "Escape") setActiveSegmentIndex(null); }}
              >
                {activeSegment && (
                  <span
                    className="storage-segment-tooltip"
                    role="tooltip"
                    aria-hidden="true"
                  >
                    {segmentTip(activeSegment)}
                  </span>
                )}
                {compositionSegments.map((segment) => (
                  <div
                    key={segment.colorIndex}
                    className="storage-seg storage-segment-color"
                    style={{
                      ...segmentColorStyle(segment.colorIndex),
                      // 构成条由 flex-grow 分配剩余空间；CSS 会为极小模块保留可辨识的
                      // 实色宽度，再从大段中等量让出空间，避免 1~2 px 色块被边缝吃掉。
                      flexGrow: segment.shareOfUsed,
                    }}
                    tabIndex={0}
                    role="img"
                    aria-label={segmentTip(segment)}
                    onPointerEnter={() => setActiveSegmentIndex(segment.colorIndex)}
                    onFocus={() => setActiveSegmentIndex(segment.colorIndex)}
                    onBlur={() => setActiveSegmentIndex(null)}
                  />
                ))}
              </div>
            </>
          )}

          {profileId !== 3 && <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0">
            {usage.segments.map((segment) => (
              <li
                key={segment.colorIndex}
                className="flex items-center gap-1.5 text-xs text-base-content/70"
              >
                <span
                  className="storage-dot storage-segment-color"
                  style={segmentColorStyle(segment.colorIndex)}
                  aria-hidden="true"
                />
                <span>{segmentLabel(segment.colorIndex)}</span>
              </li>
            ))}
          </ul>}
        </>
      ) : (
        // 失败态不能用 shimmer，否则看起来像还在读取。
        <div
          className={status === "loading" ? "storage-bar storage-bar-loading" : "storage-bar"}
          role="presentation"
        />
      )}
    </section>
  );
}
