import type { CSSProperties } from "react";
import { useI18n } from "$lib/i18n-react";
import type { BatteryChargeState } from "$lib/types";

type Props = {
  percent: number | null;
  chargeState: BatteryChargeState | null;
  compact?: boolean;
};

export default function BatteryIndicator({ percent, chargeState, compact = false }: Props) {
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
  const isCharging = chargeState === "charging";
  const isComplete = chargeState === "complete";
  const accessibleLabel = isCharging
    ? hasPercent
      ? t("status.batteryChargingPercent", { percent: clamped })
      : t("status.batteryChargingUnknown")
    : isComplete
      ? hasPercent
        ? t("status.batteryCompletePercent", { percent: clamped })
        : t("status.batteryCompleteUnknown")
      : hasPercent
        ? t("status.batteryPercent", { percent: clamped })
        : t("status.batteryUnknown");

  return (
    <div
      className={`inline-flex items-center ${isCharging ? "text-primary" : "text-base-content"} ${compact ? "gap-1 text-xs font-bold" : "gap-1.5 text-sm font-bold"}`}
      role="img"
      aria-label={accessibleLabel}
    >
      <div className={`inline-flex items-center ${compact ? "h-[1.125rem] w-[1.65rem]" : "h-5"}`} aria-hidden="true">
        <div
          className={`relative overflow-hidden border-current bg-base-300 ${compact ? "h-[0.76rem] w-[1.38rem] rounded-[0.16rem] border-[1.5px]" : "h-[1.14rem] w-[2.35rem] rounded-[0.2rem] border-2"}`}
        >
          <div
            className={`h-full ${compact ? "rounded-[0.05rem]" : "rounded-[0.08rem]"} ${fillClass} ${isCharging ? "battery-charge-flow" : ""}`}
            style={{ width: `${clamped}%` } as CSSProperties}
          />
          {(isCharging || isComplete) && (
            <svg
              viewBox="0 0 16 16"
              className={`absolute inset-1/2 size-3 -translate-x-1/2 -translate-y-1/2 drop-shadow-sm ${isCharging ? "battery-charge-bolt text-primary-content" : "text-success-content"}`}
              fill="currentColor"
            >
              {isCharging ? (
                <path d="M9.2 1 3.8 8.4h3.3L6.5 15l5.7-8H8.8z" />
              ) : (
                <path d="m2.6 8.2 3.1 3.1 7.7-7.6 1.2 1.2-8.9 8.8-4.3-4.3z" />
              )}
            </svg>
          )}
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
