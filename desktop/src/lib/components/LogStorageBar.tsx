import { useMemo } from "react";
import { logModuleLabel } from "$lib/cpr-log-i18n";
import type { LogStorageStatus } from "$lib/device-kernel/types";
import { useI18n } from "$lib/i18n-react";
import {
  buildStorageUsage,
  formatBytes,
  UNCLASSIFIED_INDEX,
  USAGE_WATERMARK_RATIO,
  type UsageSegment,
} from "$lib/log-storage";
import { softSurface } from "$lib/ui";
import type { LogStorageInfo } from "$lib/types";

type Props = {
  storage: LogStorageInfo | null;
  status?: LogStorageStatus;
};

/**
 * 设备日志分区占用条：整条代表 Flash 容量，彩色段按日志模块分类，尾部为剩余空间。
 * 悬停任一段显示模块名与占用容量；水位线标出设备开始删除最旧日志的位置。
 */
export default function LogStorageBar({ storage, status = "ready" }: Props) {
  const { locale, t } = useI18n();
  const usage = useMemo(() => buildStorageUsage(storage), [storage]);

  if (!usage) {
    if (status === "loading") return <LogStorageSkeleton />;
    return null;
  }

  const segmentLabel = (colorIndex: number) =>
    colorIndex === UNCLASSIFIED_INDEX
      ? t("logs.storageUnclassified")
      : logModuleLabel(colorIndex + 1, locale);

  const segmentTip = (segment: UsageSegment) =>
    t("logs.storageSegmentTip", {
      label: segmentLabel(segment.colorIndex),
      size: formatBytes(segment.bytes),
      count: segment.records,
    });

  const usedText = formatBytes(usage.usedBytes);
  const capacityText = formatBytes(usage.capacityBytes);
  const freeText = formatBytes(usage.freeBytes);
  const summary = t("logs.storageUsed", { used: usedText, total: capacityText });

  return (
    <section className={`grid gap-2 p-3.5 sm:p-4 ${softSurface}`} aria-label={t("logs.storageTitle")}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-base-content/60">{t("logs.storageTitle")}</span>
        <span className="text-xs font-semibold tabular-nums text-base-content/70">{summary}</span>
      </div>

      <div className="storage-bar" role="img" aria-label={summary}>
        {usage.segments.map((segment) => (
          <div
            key={segment.colorIndex}
            className={`storage-seg usage-${segment.colorIndex}`}
            style={{ width: `${segment.ratio * 100}%` }}
            data-tip={segmentTip(segment)}
          />
        ))}
        <div className="storage-seg storage-free" data-tip={t("logs.storageFreeTip", { free: freeText })}>
          <span className="text-xs tabular-nums text-base-content/50">{freeText}</span>
        </div>
        <div
          className="storage-watermark"
          style={{ left: `${USAGE_WATERMARK_RATIO * 100}%` }}
          data-tip={t("logs.storageWatermarkTip", {
            percent: Math.round(USAGE_WATERMARK_RATIO * 100),
          })}
        />
      </div>

      {usage.usedBytes > 0 && (
        <>
          <span className="text-xs text-base-content/50">{t("logs.storageComposition")}</span>
          <div className="storage-bar storage-bar-composition" role="img" aria-label={t("logs.storageComposition")}>
            {usage.segments.map((segment) => (
              <div
                key={segment.colorIndex}
                className={`storage-seg usage-${segment.colorIndex}`}
                style={{ width: `${segment.shareOfUsed * 100}%` }}
                data-tip={segmentTip(segment)}
              />
            ))}
          </div>
        </>
      )}

      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0">
        {usage.segments.map((segment) => (
          <li key={segment.colorIndex} className="flex items-center gap-1.5 text-xs text-base-content/70">
            <span className={`storage-dot usage-${segment.colorIndex}`} aria-hidden="true" />
            <span>{segmentLabel(segment.colorIndex)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 读取设备存储状态期间的占位条，避免容量条突然出现造成页面跳动。 */
function LogStorageSkeleton() {
  const { t } = useI18n();

  return (
    <section
      className={`grid gap-2 p-3.5 sm:p-4 ${softSurface}`}
      aria-label={t("logs.storageTitle")}
      aria-busy="true"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-base-content/60">{t("logs.storageTitle")}</span>
        <span className="text-xs text-base-content/50">{t("logs.storageLoading")}</span>
      </div>
      <div className="storage-bar storage-bar-loading" role="progressbar" aria-valuetext={t("logs.storageLoading")} />
    </section>
  );
}
