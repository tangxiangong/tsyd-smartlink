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
              viewBox="0 0 20 20"
              className={`absolute inset-1/2 -translate-x-1/2 -translate-y-1/2 ${compact ? "size-2.5" : "size-3.5"} ${isCharging ? "battery-charge-bolt" : "text-success-content drop-shadow-sm"}`}
              fill="currentColor"
            >
              {isCharging ? (
                <path d="M11.6 1.4 4.2 10.8h4.4l-.8 7.8 8-11H11z" />
              ) : (
                <path d="m3.2 10.2 3.9 3.9 9.6-9.5 1.5 1.5-11.1 11-5.4-5.4z" />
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
