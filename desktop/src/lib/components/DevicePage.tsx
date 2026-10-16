import { useId, type CSSProperties } from "react";
import type { DeviceProfile } from "$lib/device-kernel";
import { useI18n } from "$lib/i18n-react";
import type { BatteryDetails } from "$lib/types";
import { userFacingErrorText } from "$lib/user-facing-error";
import AppIcon from "./AppIcon";
import DeviceVersionInfo from "./DeviceVersionInfo";
import UsageTimePanel from "./UsageTimePanel";

type Props = {
  profile: DeviceProfile;
  details: BatteryDetails | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
};

function healthPresentation(percent: number | null, t: ReturnType<typeof useI18n>["t"]) {
  if (percent == null) return { label: t("battery.healthUnknown"), tone: "text-base-content/45", color: "var(--color-base-300)" };
  if (percent >= 80) return { label: t("battery.healthGood"), tone: "text-success", color: "var(--color-success)" };
  if (percent >= 60) return { label: t("battery.healthWatch"), tone: "text-warning", color: "var(--color-warning)" };
  return { label: t("battery.healthPoor"), tone: "text-error", color: "var(--color-error)" };
}

export default function DevicePage({ profile, details, loading, error, onRefresh }: Props) {
  const batteryTitleId = useId();
  const { locale, t } = useI18n();
  const visibleError = error ? userFacingErrorText(locale, error, "batteryRead") : null;
  const health = details?.stateOfHealthPercent ?? null;
  const remaining = details?.remainingCapacityMah ?? null;
  const fullCharge = details?.fullChargeCapacityMah ?? null;
  const capacityRatio = remaining != null && fullCharge != null && fullCharge > 0
    ? Math.min(100, Math.max(0, (remaining / fullCharge) * 100))
    : null;
  const healthView = healthPresentation(health, t);
  const hasDetails = details != null && Object.values(details).some((value) => value != null);

  return (
    <section
      className="liquid-device-page liquid-surface overflow-hidden rounded-box border border-base-300 shadow-sm"
      aria-label={t("device.deviceTab")}
    >
      <DeviceVersionInfo profile={profile} />

      <section aria-labelledby={batteryTitleId}>
        <header className="liquid-battery-header flex flex-wrap items-center justify-between gap-4 border-b border-base-300 px-4 py-4 sm:px-5">
          <div className="flex items-center gap-3">
            <span className="grid size-9 place-items-center rounded-xl bg-primary/10 text-primary">
              <AppIcon name="device" className="size-4" />
            </span>
            <h2 id={batteryTitleId} className="m-0 text-base font-extrabold">
              {t("battery.title")}
            </h2>
          </div>
          <button className="btn btn-outline btn-sm gap-2 font-bold" type="button" disabled={loading} onClick={onRefresh}>
            {loading
              ? <span className="loading loading-spinner loading-xs" />
              : <AppIcon name="refresh" className="size-4" />}
            {t(loading ? "battery.refreshing" : "battery.refresh")}
          </button>
        </header>

        {visibleError && (
          <div className="liquid-error-banner border-b px-4 py-3 text-sm font-semibold text-error sm:px-5" role="alert">
            {visibleError}
          </div>
        )}

        <div className="grid lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
          <article className="flex min-h-[10rem] flex-col border-b border-base-300 p-5 lg:border-b-0 lg:border-r">
            <span className="text-xs font-bold uppercase tracking-[0.1em] text-base-content/45">{t("battery.health")}</span>
            <div className="grid flex-1 place-content-center text-center">
              <div
                className="relative mx-auto grid size-24 place-items-center rounded-full"
                style={{
                  background: `conic-gradient(${healthView.color} ${(health ?? 0) * 3.6}deg, var(--color-base-200) 0deg)`,
                } as CSSProperties}
              >
                <div className="grid size-20 place-items-center rounded-full border border-base-300 bg-base-100 shadow-inner">
                  <div>
                    <strong className="block text-[1.75rem] font-black leading-none tracking-[-0.055em] tabular-nums">
                      {health == null ? "--" : health}
                      <span className="ml-1 text-base font-bold text-base-content/45">%</span>
                    </strong>
                  </div>
                </div>
              </div>
              <p className={`m-0 mt-2 text-sm font-extrabold ${healthView.tone}`}>{healthView.label}</p>
            </div>
          </article>

          <article className="flex min-h-[10rem] flex-col p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-bold uppercase tracking-[0.1em] text-base-content/45">{t("battery.details")}</span>
              <span className="text-xs font-semibold text-base-content/50">
                {t("battery.cycles")}
                <strong className="mx-1.5 text-lg font-black text-base-content tabular-nums">{details?.cycleCount ?? "--"}</strong>
                {t("battery.cyclesUnit")}
              </span>
            </div>
            <div className="grid flex-1 content-center gap-3">
              <div className="flex items-end justify-between gap-3">
                <span className="text-xs font-semibold text-base-content/55">{t("battery.remainingCapacity")}</span>
                <strong className="text-xl font-black tabular-nums">
                  {remaining ?? "--"}
                  <span className="ml-1 text-xs font-bold text-base-content/45">{t("battery.capacityUnit")}</span>
                </strong>
              </div>
              <progress className="progress progress-primary h-2" value={capacityRatio ?? 0} max="100" />
              <div className="flex items-center justify-between gap-3 text-xs font-semibold text-base-content/50">
                <span>{t("battery.fullChargeCapacity")}</span>
                <span className="tabular-nums">{fullCharge == null ? "--" : `${fullCharge} ${t("battery.capacityUnit")}`}</span>
              </div>
            </div>
          </article>
        </div>

        {!loading && !error && !hasDetails && (
          <p className="m-0 border-t border-dashed border-base-300 bg-base-200/45 px-4 py-3 text-sm font-semibold text-base-content/55 sm:px-5">
            {t("battery.unavailable")}
          </p>
        )}
      </section>
      {profile.profileId === 1 && <UsageTimePanel profile={profile} />}
    </section>
  );
}
