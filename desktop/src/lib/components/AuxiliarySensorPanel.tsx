import { useI18n } from "$lib/i18n-react";
import type { ConnectionKind } from "$lib/types";
import { plainBadge, surface } from "$lib/ui";

type Props = {
  transport: ConnectionKind;
  etco2Mmhg: number | null;
  respirationRateBpm: number | null;
  spo2Percent: number | null;
  pulseRateBpm: number | null;
};

function formatReading(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "--";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export default function AuxiliarySensorPanel({
  transport,
  etco2Mmhg,
  respirationRateBpm,
  spo2Percent,
  pulseRateBpm,
}: Props) {
  const { t } = useI18n();
  const hasEtco2 = etco2Mmhg !== null && Number.isFinite(etco2Mmhg);
  const hasRespirationRate = respirationRateBpm !== null && Number.isFinite(respirationRateBpm);
  const hasCo2Reading = hasEtco2 || hasRespirationRate;
  const hasSpo2 = spo2Percent !== null && Number.isFinite(spo2Percent);
  const hasPulseRate = pulseRateBpm !== null && Number.isFinite(pulseRateBpm);
  const hasPulseOx = hasSpo2 || hasPulseRate;

  return (
    <section className="grid gap-3" aria-label={t("sensor.title")}>
      <div className="flex items-center gap-3">
        <h2 className="m-0 text-sm font-extrabold uppercase tracking-[0.08em] text-base-content/65">
          {t("sensor.title")}
        </h2>
        <span className="h-px flex-1 bg-base-300" aria-hidden="true" />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <article className={`grid min-h-[8.5rem] grid-cols-[auto_minmax(0,1fr)] gap-4 p-4 ${surface}`}>
          <div className="grid size-12 place-items-center rounded-2xl border border-warning/25 bg-warning/10 font-black text-warning">
            CO₂
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm font-extrabold">{t("sensor.etco2Sensor")}</strong>
              <span className={`${plainBadge(hasCo2Reading ? "ok" : "muted")} badge-sm`}>
                {hasCo2Reading ? t("sensor.receiving") : t("sensor.waiting")}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <strong className="text-2xl font-extrabold leading-none tabular-nums">
                  {formatReading(etco2Mmhg)}
                </strong>
                <span className="ml-1 text-xs font-bold text-base-content/50">mmHg</span>
                <span className="mt-1 block text-xs font-semibold text-base-content/50">EtCO₂</span>
              </div>
              <div>
                <strong className="text-2xl font-extrabold leading-none tabular-nums">
                  {formatReading(respirationRateBpm)}
                </strong>
                <span className="ml-1 text-xs font-bold text-base-content/50">
                  {t("sensor.respirationRateUnit")}
                </span>
                <span className="mt-1 block text-xs font-semibold text-base-content/50">
                  {t("sensor.respirationRate")}
                </span>
              </div>
            </div>
          </div>
        </article>

        {transport === "wifi" && (
          <article className={`grid min-h-[8.5rem] grid-cols-[auto_minmax(0,1fr)] gap-4 p-4 ${surface}`}>
            <div className="grid size-12 place-items-center rounded-2xl border border-info/25 bg-info/10 font-black text-info">
              SpO₂
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-sm font-extrabold">{t("sensor.pulseOximeter")}</strong>
                <div className="flex items-center gap-1.5">
                  <span className={`${plainBadge("info")} badge-sm`}>{t("sensor.wifiOnly")}</span>
                  <span className={`${plainBadge(hasPulseOx ? "ok" : "muted")} badge-sm`}>
                    {hasPulseOx ? t("sensor.receiving") : t("sensor.waiting")}
                  </span>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <strong className="text-2xl font-extrabold leading-none tabular-nums">
                    {formatReading(spo2Percent)}
                  </strong>
                  <span className="ml-1 text-xs font-bold text-base-content/50">%</span>
                  <span className="mt-1 block text-xs font-semibold text-base-content/50">SpO₂</span>
                </div>
                <div>
                  <strong className="text-2xl font-extrabold leading-none tabular-nums">
                    {formatReading(pulseRateBpm)}
                  </strong>
                  <span className="ml-1 text-xs font-bold text-base-content/50">bpm</span>
                  <span className="mt-1 block text-xs font-semibold text-base-content/50">
                    {t("sensor.pulseRate")}
                  </span>
                </div>
              </div>
            </div>
          </article>
        )}
      </div>
    </section>
  );
}
