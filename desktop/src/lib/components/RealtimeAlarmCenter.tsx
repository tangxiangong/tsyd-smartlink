import { restoreControlFocus } from "$lib/focus-restoration";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useI18n } from "$lib/i18n-react";
import { plainBadge, surface } from "$lib/ui";
import { AlarmLifecycle, type MachineLog } from "$lib/types";
import { connectionAlarmHistory, selectActiveAlarms, type AlarmEntry } from "$lib/components/alarm-aggregation";

export type RealtimeAlarmSource = {
  id: string;
  profileId: number;
  deviceName: string;
  logs: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
  currentAlarms?: readonly MachineLog[];
};

type Props = {
  sources: readonly RealtimeAlarmSource[];
  showDeviceName?: boolean;
  notificationPlacement?: "before-actions" | "viewport";
};

function alarmSeverityLabel(
  level: MachineLog["level"],
  t: ReturnType<typeof useI18n>["t"],
) {
  return level === "ERROR" ? t("realtime.faultLabel") : t("realtime.warning");
}

/**
 * Shared realtime alarm surface used by every supported device workspace.
 * Existing alarms populate history without replaying old toasts; only alarm
 * records appended after mount produce the three-second stacked notification.
 */
export default function RealtimeAlarmCenter({ sources, showDeviceName = false, notificationPlacement = "viewport" }: Props) {
  const anchoredNotifications = notificationPlacement === "before-actions";
  const { t } = useI18n();
  const historyId = useId();
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const [activeAlarmKeys, setActiveAlarmKeys] = useState<string[]>([]);
  const [seenAlarmKeys, setSeenAlarmKeys] = useState<string[]>(() =>
    sources.flatMap((source) => source.logs
      .filter((log) => log.level === "ERROR" || log.level === "WARN")
      .map((log) => `${source.id}:${log.id}`)),
  );
  const [clearedAlarmKeys, setClearedAlarmKeys] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);
  const alarmTimersRef = useRef(new Map<string, number>());

  useEffect(() => {
    if (alarmHistoryOpen) document.getElementById(historyId)?.focus();
  }, [alarmHistoryOpen, historyId]);

  function restoreHistoryFocus() {
    queueMicrotask(() => restoreControlFocus(historyTrigger.current));
  }

  const alarmHistory = useMemo(() => {
    return sources.flatMap((source) => {
      const alarms = source.logs
        .filter((alarm) => (alarm.level === "ERROR" || alarm.level === "WARN")
          && alarm.alarmLifecycle === AlarmLifecycle.Transient)
        .map((alarm): AlarmEntry => ({
          key: `${source.id}:${alarm.id}`,
          profileId: source.profileId,
          sourceId: source.id,
          alarm,
          deviceName: source.deviceName,
          lifecycle: AlarmLifecycle.Transient,
        }))
        .filter((entry) => !clearedAlarmKeys.includes(entry.key));
      return alarms;
    });
  }, [clearedAlarmKeys, sources]);
  const currentAlarms = useMemo(
    () => sources.flatMap((source) => (source.currentAlarms ?? (source.currentAlarm ? [source.currentAlarm] : []))
      .filter((alarm) => alarm.alarmLifecycle === AlarmLifecycle.Active)
      .map((alarm) => ({
        key: `${source.id}:${alarm.id}`, profileId: source.profileId, sourceId: source.id,
        alarm, deviceName: source.deviceName, lifecycle: AlarmLifecycle.Active,
      }))),
    [sources],
  );
  const displayedAlarmHistory = connectionAlarmHistory.update(sources.map((source) => source.id), currentAlarms, alarmHistory);
  const warningAlarmCount = displayedAlarmHistory.filter((entry) => entry.alarm.level === "WARN").length;
  const errorAlarmCount = displayedAlarmHistory.filter((entry) => entry.alarm.level === "ERROR").length;
  const timedActiveAlarms = activeAlarmKeys
    .map((key) => alarmHistory.find((entry) => entry.key === key))
    .filter((entry): entry is AlarmEntry => Boolean(entry));
  const { activeAlarms, shadowedEventKeys } = selectActiveAlarms(
    currentAlarms,
    timedActiveAlarms,
  );
  const shadowedEventKeySignature = shadowedEventKeys.join("\u0000");

  function dismissAlarm(key: string) {
    const timer = alarmTimersRef.current.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    alarmTimersRef.current.delete(key);
    setActiveAlarmKeys((current) => current.filter((alarmKey) => alarmKey !== key));
  }

  function clearAlarm(key: string) {
    connectionAlarmHistory.clear(displayedAlarmHistory.filter((entry) => entry.key === key));
    setClearedAlarmKeys((current) => Array.from(new Set([...current, key])));
    dismissAlarm(key);
    restoreHistoryFocus();
  }

  function clearAllAlarms() {
    connectionAlarmHistory.clear(displayedAlarmHistory);
    setClearedAlarmKeys((current) =>
      Array.from(new Set([...current, ...alarmHistory.map((entry) => entry.key)])),
    );
    setActiveAlarmKeys([]);
    setAlarmHistoryOpen(false);
    restoreHistoryFocus();
  }

  useEffect(() => {
    const unseenAlarms = alarmHistory.filter((entry) => !seenAlarmKeys.includes(entry.key));
    const unseenAlarmKeys = unseenAlarms.map((entry) => entry.key);

    if (unseenAlarmKeys.length === 0) return;

    const newAlarmKeys = unseenAlarms
      .filter((entry) => entry.lifecycle === AlarmLifecycle.Transient)
      .slice(0, 3)
      .map((entry) => entry.key);
    setSeenAlarmKeys((current) => Array.from(new Set([...current, ...unseenAlarmKeys])));
    if (newAlarmKeys.length > 0) {
      setActiveAlarmKeys((current) =>
        Array.from(new Set([...newAlarmKeys, ...current])).slice(0, 3),
      );
    }

    newAlarmKeys.forEach((key) => {
      if (alarmTimersRef.current.has(key)) return;
      const timer = window.setTimeout(() => dismissAlarm(key), 3_000);
      alarmTimersRef.current.set(key, timer);
    });
    // dismissAlarm deliberately remains local so the timeout always updates
    // this alarm center instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory]);

  useEffect(() => {
    if (shadowedEventKeySignature.length === 0) return;
    const shadowed = new Set(shadowedEventKeySignature.split("\u0000"));
    shadowed.forEach((key) => {
      const timer = alarmTimersRef.current.get(key);
      if (timer !== undefined) window.clearTimeout(timer);
      alarmTimersRef.current.delete(key);
    });
    setActiveAlarmKeys((current) => current.filter((key) => !shadowed.has(key)));
  }, [shadowedEventKeySignature]);

  useEffect(
    () => () => {
      alarmTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      alarmTimersRef.current.clear();
    },
    [],
  );

  return (
    <>
      {activeAlarms.length > 0 && (
        <div
          className={anchoredNotifications ? "alarm-anchored-region" : "pointer-events-none fixed inset-x-3 top-[3.8rem] z-[60] sm:inset-x-auto sm:right-5 sm:w-[min(22rem,36vw)]"}
        >
          {activeAlarms.map((entry, index) => (
            <div
              key={entry.key}
              role="alert"
              className={`alert absolute inset-x-0 top-0 gap-2 py-2.5 shadow-lg backdrop-blur ${
                entry.alarm.level === "ERROR"
                  ? "alert-error [animation:alarm-pulse_1.4s_ease-in-out_infinite]"
                  : "alert-warning"
              }`}
              style={
                {
                  zIndex: activeAlarms.length - index,
                  transform: `translateY(${index * 0.45}rem) scale(${1 - index * 0.035})`,
                  opacity: 1 - index * 0.08,
                } as CSSProperties
              }
              aria-label={entry.alarm.summary}
            >
              <span className="badge badge-sm border-0 bg-black/10 font-bold">
                {alarmSeverityLabel(entry.alarm.level, t)}
              </span>
              {showDeviceName ? (
                <span className="grid min-w-0 flex-1 gap-0.5 leading-tight">
                  <strong className="truncate text-xs">{entry.deviceName}</strong>
                  <span className="break-words text-sm font-semibold leading-snug whitespace-normal">
                    {entry.alarm.summary}
                  </span>
                </span>
              ) : (
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                  {entry.alarm.summary}
                </span>
              )}
              {entry.lifecycle === AlarmLifecycle.Transient && (
                <button
                  className="btn btn-ghost btn-xs btn-circle pointer-events-auto ml-auto shrink-0 text-current hover:bg-black/10"
                  type="button"
                  aria-label={t("realtime.dismissAlert", { summary: entry.alarm.summary })}
                  title={t("realtime.dismissAlert", { summary: entry.alarm.summary })}
                  onClick={() => dismissAlarm(entry.key)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {displayedAlarmHistory.length > 0 && (
        <div className="alarm-history-shell" onKeyDown={(event) => {
          if (event.key === "Escape" && alarmHistoryOpen) {
            event.stopPropagation();
            setAlarmHistoryOpen(false);
            historyTrigger.current?.focus();
          }
        }}>
          {alarmHistoryOpen && (
            <section
              id={historyId}
              tabIndex={-1}
              className={`alarm-history-panel grid min-h-0 w-full min-w-0 gap-2.5 overflow-hidden p-3 shadow-2xl ${surface}`}
              aria-label={t("realtime.connectionAlerts")}
            >
              <div className="flex min-w-0 items-center justify-between gap-3">
                <strong className="text-sm font-extrabold">
                  {t("realtime.connectionAlerts")}
                </strong>
                <button
                  className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error"
                  type="button"
                  disabled={displayedAlarmHistory.length === 0}
                  onClick={clearAllAlarms}
                >
                  {t("realtime.clearAll")}
                </button>
              </div>
              <div className="grid min-h-0 min-w-0 gap-1.5 overflow-y-auto">
                {displayedAlarmHistory.map((entry) => (
                  <article
                    key={entry.key}
                    className={`grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-field border bg-base-200 px-2.5 py-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center ${
                      entry.alarm.level === "ERROR" ? "border-error/35" : "border-warning/30"
                    }`}
                  >
                    <span
                      className={`${plainBadge(
                        entry.alarm.level === "ERROR" ? "danger" : "warn",
                      )} badge-sm min-w-[3.6rem] justify-center`}
                    >
                      {alarmSeverityLabel(entry.alarm.level, t)}
                    </span>
                    <div className="grid min-w-0 gap-px">
                      {showDeviceName && (
                        <span className="truncate text-[0.68rem] font-extrabold text-primary">
                          {entry.deviceName}
                        </span>
                      )}
                      <strong className="truncate text-sm font-bold">{entry.alarm.event}</strong>
                      <span className="break-words text-xs font-medium leading-relaxed text-base-content/60">
                        {entry.alarm.summary}
                      </span>
                    </div>
                    <div className="col-start-2 flex items-center justify-between gap-2 sm:col-start-auto">
                      <time className="truncate text-xs font-medium tabular-nums text-base-content/55">
                        {entry.alarm.time}
                      </time>
                      <button
                        className="btn btn-ghost btn-xs text-base-content/60 hover:btn-error"
                        type="button"
                        aria-label={t("realtime.clearAlarm", { summary: entry.alarm.summary })}
                        onClick={() => clearAlarm(entry.key)}
                      >
                        {t("realtime.clear")}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          <button
            ref={historyTrigger}
            className="liquid-alarm-capsule inline-flex min-h-10 items-center gap-1.5 rounded-full px-2.5 font-extrabold transition-transform hover:-translate-y-0.5"
            type="button"
            aria-expanded={alarmHistoryOpen}
            aria-controls={alarmHistoryOpen ? historyId : undefined}
            aria-label={t("realtime.showAlarmInfo", {
              warning: warningAlarmCount,
              error: errorAlarmCount,
            })}
            onClick={() => setAlarmHistoryOpen((open) => !open)}
          >
            <span className={`${plainBadge("warn")} badge-sm`}>
              {t("realtime.warning")}
              <strong className="ml-1 tabular-nums">{warningAlarmCount}</strong>
            </span>
            <span className={`${plainBadge("danger")} badge-sm`}>
              {t("realtime.faultLabel")}
              <strong className="ml-1 tabular-nums">{errorAlarmCount}</strong>
            </span>
          </button>
        </div>
      )}
    </>
  );
}
