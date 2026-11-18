import { Notifications, cleanup, computed, effect, signal, type Accessor } from "nsh";
import { AlarmHistoryContent, AlarmNoticeList } from "tsyd-smartlink/native";
import {
  connectionAlarmHistory, selectActiveAlarms, type AlarmEntry, type RealtimeAlarmSource,
} from "./lib/components/alarm-aggregation";
import { createSystemNotifier, SystemAlarmTracker } from "./lib/system-alarm-tracker";
import { AlarmLifecycle, type PageKey } from "./lib/types";
import type { Preferences } from "./preferences";

const noticeLimit = 3;
const noticeLifetimeMs = 3000;

export function createAlarms(
  sources: Accessor<RealtimeAlarmSource[]>,
  preferences: Preferences,
  page: Accessor<PageKey>,
  sourceId: Accessor<string | null>,
) {
  const { t } = preferences;
  const history = signal<AlarmEntry[]>([]);
  const active = signal<AlarmEntry[]>([]);
  const open = signal(false);
  let timed = new Map<string, ReturnType<typeof setTimeout>>();
  let scopeKey: string | undefined;
  let seen = new Set<string>();
  const tracker = new SystemAlarmTracker();
  const notify = createSystemNotifier({
    available: () => true,
    granted: async () => await Notifications.permission() === "granted",
    request: () => Notifications.requestPermission(),
    send: async message => { await Notifications.show({ id: crypto.randomUUID(), ...message }); },
  });
  const current = computed(() => sources().flatMap(source => (
    source.currentAlarms ?? (source.currentAlarm ? [source.currentAlarm] : [])
  ).filter(alarm => alarm.alarmLifecycle === AlarmLifecycle.Active).map(alarm => ({
    sourceId: source.id, profileId: source.profileId, deviceName: source.deviceName,
    key: `${source.id}:${alarm.id}`, alarm, lifecycle: AlarmLifecycle.Active,
  }))));
  const events = computed(() => sources().flatMap(source => source.logs
    .filter(alarm => (alarm.level === "WARN" || alarm.level === "ERROR") && alarm.alarmLifecycle === AlarmLifecycle.Transient)
    .map(alarm => ({
      sourceId: source.id, profileId: source.profileId, deviceName: source.deviceName,
      key: `${source.id}:${alarm.id}`, alarm, lifecycle: AlarmLifecycle.Transient,
    }))));
  const visible = (entry: AlarmEntry) => sourceId() === null || entry.sourceId === sourceId();

  function stopTimer(key: string) {
    clearTimeout(timed.get(key));
    timed.delete(key);
  }

  function updateActive() {
    const entries = new Map(events().filter(visible).map(entry => [entry.key, entry]));
    const snippets = [...timed.keys()].flatMap(key => {
      const entry = entries.get(key);
      if (entry) return [entry];
      stopTimer(key);
      return [];
    });
    const { activeAlarms, shadowedEventKeys } = selectActiveAlarms(current().filter(visible), snippets);
    active.set(activeAlarms);
    for (const key of shadowedEventKeys) stopTimer(key);
  }
  function dismiss(key: string) {
    stopTimer(key);
    updateActive();
  }
  function clear(entries: readonly AlarmEntry[]) {
    connectionAlarmHistory.clear(entries);
    const removed = new Set(entries.map(entry => entry.key));
    history.update(items => items.filter(entry => !removed.has(entry.key)));
    // 清除历史可能涉及很多记录。只停止仍在运行的提醒，并一次刷新当前提醒。
    for (const key of timed.keys()) {
      if (removed.has(key)) stopTimer(key);
    }
    updateActive();
  }

  effect(() => {
    history.set(connectionAlarmHistory.update(sources().map(source => source.id), current(), events()));
  });
  effect(() => {
    // 清完最后一条或设备断线时胶囊会移除，后续新报警要等用户再次打开历史。
    if (open() && !history().some(visible)) open.set(false);
  });

  effect(() => {
    const nextScope = `${page()}:${sourceId() ?? ""}`;
    const snapshot = events().filter(visible);
    if (scopeKey !== nextScope) {
      // 切换工作区时，已有提醒留在历史，不重放从其他页面看到的瞬态通知。
      scopeKey = nextScope;
      for (const timer of timed.values()) clearTimeout(timer);
      timed.clear();
      seen = new Set(snapshot.map(entry => entry.key));
      open.set(false);
    } else {
      const fresh = snapshot.filter(entry => !seen.has(entry.key));
      for (const entry of fresh) seen.add(entry.key);
      if (fresh.length > 0) {
        const keys = [...fresh.map(entry => entry.key), ...timed.keys()].slice(0, noticeLimit);
        const scheduled = new Map(keys.map(key => [
          key, timed.get(key) ?? setTimeout(() => dismiss(key), noticeLifetimeMs),
        ]));
        for (const [key, timer] of timed) {
          if (!scheduled.has(key)) clearTimeout(timer);
        }
        timed = scheduled;
      }
    }
    updateActive();
  });

  effect(() => {
    for (const { deviceName, alarm } of tracker.update(sources(), preferences.notifications())) {
      const severity = t(alarm.level === "ERROR" ? "realtime.faultLabel" : "realtime.warning");
      void notify({ title: `${deviceName} · ${severity}`, body: alarm.summary });
    }
  });
  cleanup(() => { for (const timer of timed.values()) clearTimeout(timer); });
  return { history, active, open, dismiss, clear };
}

export function AlarmHistory(props: {
  state: ReturnType<typeof createAlarms>; preferences: Preferences; sourceId: string | null; showDeviceName: boolean;
}) {
  const { t } = props.preferences;
  const entries = computed(() => props.state.history().filter(entry => !props.sourceId || entry.sourceId === props.sourceId));
  const rows = computed(() => entries().map(entry => ({
    key: entry.key,
    severity: t(entry.alarm.level === "ERROR" ? "realtime.faultLabel" : "realtime.warning"),
    deviceName: props.showDeviceName ? entry.deviceName : null,
    title: entry.alarm.event,
    detail: entry.alarm.summary,
    time: entry.alarm.time,
    clearLabel: t("realtime.clearAlarm", { summary: entry.alarm.summary }),
    error: entry.alarm.level === "ERROR",
  })));
  return <AlarmHistoryContent rows={rows()} title={t("realtime.connectionAlerts")} emptyLabel={t("realtime.none")}
    clearLabel={t("realtime.clear")} clearAllLabel={t("realtime.clearAll")}
    onClearRow={({ key }) => {
      const entry = entries().find(item => item.key === key);
      if (entry) props.state.clear([entry]);
    }}
    onClearAll={() => { props.state.clear(entries()); props.state.open.set(false); }} />;
}

export function AlarmNotices(props: { state: ReturnType<typeof createAlarms>; preferences: Preferences; showDeviceName: boolean }) {
  const { t } = props.preferences;
  const rows = computed(() => props.state.active().map(entry => ({
    key: entry.key,
    severity: t(entry.alarm.level === "ERROR" ? "realtime.faultLabel" : "realtime.warning"),
    deviceName: props.showDeviceName ? entry.deviceName : null,
    message: entry.alarm.summary,
    dismissLabel: entry.lifecycle === AlarmLifecycle.Transient
      ? t("realtime.dismissAlert", { summary: entry.alarm.summary }) : null,
    error: entry.alarm.level === "ERROR",
  })));
  return <AlarmNoticeList rows={rows()} onDismiss={({ key }) => props.state.dismiss(key)} />;
}
