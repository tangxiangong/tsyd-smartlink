import { useEffect, useId, useState } from "react";
import type { DeviceProfile } from "$lib/device-kernel";
import type { UsageTimeDetails } from "$lib/types";
import { getBleUsageTime } from "$lib/ble-client";
import { getWifiUsageTime } from "$lib/wifi-client";
import { useI18n } from "$lib/i18n-react";
import { formatUsageDay, formatUsageDuration } from "$lib/usage-time";
import AppIcon from "./AppIcon";

export default function UsageTimePanel({ profile }: { profile: DeviceProfile }) {
  const titleId = useId();
  const { t } = useI18n();
  const [details, setDetails] = useState<UsageTimeDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setFailed(false);
    setDetails(null);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const load = () => {
      attempts++;
      const request = profile.transport === "bluetooth"
        ? getBleUsageTime(profile.address) : getWifiUsageTime(profile.address);
      void request.then(value => {
        if (!current) return;
        // Storage can still be initializing just after the device connects.
        if (value.status === "loading" && attempts < 5) {
          retryTimer = setTimeout(load, 1_000);
          return;
        }
        setDetails(value.status === "loading" ? null : value);
        setFailed(value.status === "loading");
        setLoading(false);
      }).catch(() => {
        if (!current) return;
        setFailed(true);
        setLoading(false);
      });
    };
    load();
    return () => { current = false; clearTimeout(retryTimer); };
  }, [profile.sessionId, profile.address, profile.transport, refresh]);

  const status = loading || details?.status === "loading" ? "usage.loading"
    : failed || !details ? "usage.readFailed"
    : details.status === "storageError"
      ? details.totalSeconds == null ? "usage.readFailed" : "usage.saveFailed"
      : "usage.ready";
  const warning = status === "usage.readFailed" || status === "usage.saveFailed";

  const totals = [
    { label: "usage.today", seconds: details?.daySeconds[6] },
    { label: "usage.total", seconds: details?.totalSeconds },
  ] as const;

  return (
    <section className="border-t border-base-300" aria-labelledby={titleId} aria-busy={loading}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 px-4 py-4 sm:px-5">
        <div>
          <h2 id={titleId} className="m-0 text-base font-extrabold">{t("usage.title")}</h2>
          <p className="m-0 mt-1 text-sm text-base-content/70">{t("usage.description")}</p>
        </div>
        <button className="btn btn-outline btn-sm gap-2 font-bold" type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>
          {loading ? <span className="loading loading-spinner loading-xs" /> : <AppIcon name="refresh" className="size-4" />}
          {t(loading ? "battery.refreshing" : "battery.refresh")}
        </button>
      </header>
      <p className={`m-0 px-4 pt-4 text-sm sm:px-5 ${warning ? "text-warning" : "text-base-content/70"}`} role={warning ? "alert" : "status"}>{t(status)}</p>
      <dl className="m-0 grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
        {totals.map(({label, seconds}) => (
          <div key={label} className="min-w-0">
            <dt className="text-sm text-base-content/70">{t(label)}</dt>
            <dd className="m-0 mt-1 break-all text-2xl font-extrabold tabular-nums">{formatUsageDuration(seconds)}</dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-base-300 px-4 py-4 sm:px-5">
        <h3 className="m-0 mb-2 text-sm font-bold">{t("usage.week")}</h3>
        <dl className="m-0 grid gap-x-8 sm:grid-cols-2">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 py-2 text-sm">
              <dt>{details ? formatUsageDay(details.firstDay + i) : "--"}</dt>
              <dd className="m-0 font-semibold tabular-nums">{formatUsageDuration(details?.daySeconds[i])}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
