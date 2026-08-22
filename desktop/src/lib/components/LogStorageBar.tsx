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
import { buttonBase, softSurface } from "$lib/ui";
import type { LogStorageInfo } from "$lib/types";

type Props = {
  storage: LogStorageInfo | null;
  status?: LogStorageStatus;
  error?: string | null;
  onRefresh?: () => void;
};

/**
 * 设备日志分区占用。上面一条按真实比例表示 Flash 容量，尾部为剩余空间；下面一条把
 * 已用空间拉满全宽表示模块构成——16 MiB 要 29 万条才填满，否则各段在容量条上不足 1 px。
 *
 * 面板在任何状态下都渲染：读取失败、设备未提供存储信息、旧固件不认识查询帧时，都要留下
 * 可见的说明和重试入口，否则"读取失败"和"这个版本没有这个功能"在界面上无法区分。
 */
export default function LogStorageBar({ storage, status = "ready", error = null, onRefresh }: Props) {
  const { locale, t } = useI18n();
  const usage = useMemo(() => buildStorageUsage(storage), [storage]);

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
          {error ? t("logs.storageFailedReason", { message: error }) : t("logs.storageFailed")}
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
          {headerNote()}
          {onRefresh && (
            <button
              type="button"
              className={`${buttonBase} btn-ghost btn-xs`}
              onClick={onRefresh}
              disabled={status === "loading"}
            >
              {t("logs.storageRefresh")}
            </button>
          )}
        </div>
      </div>

      {usage ? (
        <>
          <div className="storage-bar" role="img" aria-label={summary ?? t("logs.storageTitle")}>
            {usage.segments.map((segment) => (
              <div
                key={segment.colorIndex}
                className={`storage-seg usage-${segment.colorIndex}`}
                style={{ width: `${segment.ratio * 100}%` }}
                data-tip={segmentTip(segment)}
              />
            ))}
            <div
              className="storage-seg storage-free"
              data-tip={t("logs.storageFreeTip", { free: formatBytes(usage.freeBytes) })}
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

          {usage.usedBytes > 0 && (
            <>
              <span className="text-xs text-base-content/50">{t("logs.storageComposition")}</span>
              <div
                className="storage-bar storage-bar-composition"
                role="img"
                aria-label={t("logs.storageComposition")}
              >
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
              <li
                key={segment.colorIndex}
                className="flex items-center gap-1.5 text-xs text-base-content/70"
              >
                <span className={`storage-dot usage-${segment.colorIndex}`} aria-hidden="true" />
                <span>{segmentLabel(segment.colorIndex)}</span>
              </li>
            ))}
          </ul>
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
