import type { CSSProperties } from "react";
import { useI18n } from "$lib/i18n-react";

type Props = {
  percent: number | null;
  compact?: boolean;
};

export default function BatteryIndicator({ percent, compact = false }: Props) {
  const { t } = useI18n();
  const hasPercent = percent !== null && Number.isFinite(percent);
  const clamped = hasPercent ? Math.min(100, Math.max(0, Math.round(percent))) : 0;
  const fillClass = !hasPercent
    ? "bg-transparent"
    : clamped <= 20
      ? "bg-error"
      : clamped <= 40
        ? "bg-warning"
        : "bg-success";

  return (
    <div
      className={`inline-flex items-center text-base-content ${compact ? "gap-1 text-xs font-bold" : "gap-1.5 text-sm font-bold"}`}
      role="img"
      aria-label={hasPercent ? t("status.batteryPercent", { percent: clamped }) : t("status.batteryUnknown")}
    >
      <div className={`inline-flex items-center ${compact ? "h-[1.125rem] w-[1.65rem]" : "h-5"}`} aria-hidden="true">
        <div
          className={`relative overflow-hidden border-current bg-base-300 ${compact ? "h-[0.76rem] w-[1.38rem] rounded-[0.16rem] border-[1.5px]" : "h-[1.14rem] w-[2.35rem] rounded-[0.2rem] border-2"}`}
        >
          <div
            className={`h-full ${compact ? "rounded-[0.05rem]" : "rounded-[0.08rem]"} ${fillClass}`}
            style={{ width: `${clamped}%` } as CSSProperties}
          />
        </div>
        <div
          className={`bg-current ${compact ? "h-[0.36rem] w-[0.12rem] rounded-r-[0.12rem]" : "h-[0.52rem] w-[0.18rem] rounded-r-[0.16rem]"}`}
        />
      </div>
      <span className={`text-right text-base-content/60 ${compact ? "min-w-8" : "min-w-[2.35rem]"}`}>
        {hasPercent ? `${clamped}%` : "--"}
      </span>
    </div>
  );
}
