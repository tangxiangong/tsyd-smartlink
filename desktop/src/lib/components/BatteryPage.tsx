import type { CSSProperties } from "react";
import { useI18n } from "$lib/i18n-react";
import type { BatteryDetails } from "$lib/types";
import { surface } from "$lib/ui";
import { userFacingErrorText } from "$lib/user-facing-error";
import AppIcon from "./AppIcon";

type Props = {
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

export default function BatteryPage({ details, loading, error, onRefresh }: Props) {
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
    <section className="grid gap-4 sm:gap-5" aria-labelledby="battery-page-title">
      <header className={`flex flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-5 ${surface}`}>
        <div className="min-w-0">
          <h2 id="battery-page-title" className="m-0 text-lg font-extrabold tracking-[-0.02em]">
            {t("battery.title")}
          </h2>
          <p className="m-0 mt-1 text-sm font-medium leading-relaxed text-base-content/55">
            {t("battery.description")}
          </p>
        </div>
        <button className="btn btn-outline btn-sm gap-2 font-bold" type="button" disabled={loading} onClick={onRefresh}>
          {loading
            ? <span className="loading loading-spinner loading-xs" />
            : <AppIcon name="refresh" className="size-4" />}
          {t(loading ? "battery.refreshing" : "battery.refresh")}
        </button>
      </header>

      {visibleError && (
        <div className="alert alert-error py-3 text-sm font-semibold" role="alert">
          {visibleError}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <article className={`grid min-h-[17rem] place-items-center p-5 text-center ${surface}`}>
          <div>
            <div
              className="relative mx-auto grid size-40 place-items-center rounded-full"
              style={{
                background: `conic-gradient(${healthView.color} ${(health ?? 0) * 3.6}deg, var(--color-base-200) 0deg)`,
              } as CSSProperties}
            >
              <div className="grid size-[8.35rem] place-items-center rounded-full border border-base-300 bg-base-100 shadow-inner">
                <div>
                  <strong className="block text-[2.7rem] font-black leading-none tracking-[-0.055em] tabular-nums">
                    {health == null ? "--" : health}
                    <span className="ml-1 text-lg font-bold text-base-content/45">%</span>
                  </strong>
                  <span className="mt-2 block text-xs font-bold uppercase tracking-[0.12em] text-base-content/45">
                    {t("battery.health")}
                  </span>
                </div>
              </div>
            </div>
            <p className={`m-0 mt-4 text-sm font-extrabold ${healthView.tone}`}>{healthView.label}</p>
          </div>
        </article>

        <div className="grid gap-4 sm:grid-cols-2">
          <article className={`grid content-between gap-5 border-t-[3px] border-t-info p-4 sm:p-5 ${surface}`}>
            <span className="text-xs font-bold uppercase tracking-[0.1em] text-base-content/45">{t("battery.cycles")}</span>
            <strong className="text-[clamp(2.25rem,4vw,3.5rem)] font-black leading-none tracking-[-0.055em] tabular-nums">
              {details?.cycleCount ?? "--"}
              <span className="ml-2 text-sm font-bold tracking-normal text-base-content/45">{t("battery.cyclesUnit")}</span>
            </strong>
          </article>

          <article className={`grid content-between gap-5 border-t-[3px] border-t-primary p-4 sm:p-5 ${surface}`}>
            <span className="text-xs font-bold uppercase tracking-[0.1em] text-base-content/45">{t("battery.capacity")}</span>
            <div className="grid gap-3">
              <div className="flex items-end justify-between gap-3">
                <span className="text-xs font-semibold text-base-content/55">{t("battery.remainingCapacity")}</span>
                <strong className="text-2xl font-black tabular-nums">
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

          {!loading && !error && !hasDetails && (
            <p className="m-0 rounded-box border border-dashed border-base-300 bg-base-200/45 px-4 py-3 text-sm font-semibold text-base-content/55 sm:col-span-2">
              {t("battery.unavailable")}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
