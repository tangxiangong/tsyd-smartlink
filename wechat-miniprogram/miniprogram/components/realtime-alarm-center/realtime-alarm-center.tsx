import { useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "@tarojs/components";
import { Button } from "../app-button/app-button";
import { AlarmLifecycle, type MachineLog } from "../../services/types";
import { connectionAlarmHistory, selectActiveAlarms, type AlarmEntry } from "./alarm-aggregation";
import "./realtime-alarm-center.css";

export type RealtimeAlarmSource = {
  id: string;
  profileId: number;
  deviceName: string;
  logs: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
  currentAlarms?: readonly MachineLog[];
};

type SharedProps = {
  showDeviceName?: boolean;
  notificationPlacement?: "before-actions" | "viewport";
};

type MultiSourceProps = SharedProps & {
  sources: readonly RealtimeAlarmSource[];
  logs?: never;
  currentAlarm?: never;
  profileId?: never;
};

type SingleSourceProps = SharedProps & {
  sourceId: string;
  sources?: never;
  logs?: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
  currentAlarms?: readonly MachineLog[];
  profileId: number;
};

type Props = MultiSourceProps | SingleSourceProps;

const EMPTY_ALARM_LOGS: readonly MachineLog[] = [];

function isMultiSourceProps(props: Props): props is MultiSourceProps {
  return props.sources !== undefined;
}

export function RealtimeAlarmCenter(props: Props) {
  const showDeviceName = props.showDeviceName ?? false;
  const anchoredNotifications = props.notificationPlacement === "before-actions";
  const alarmSources: readonly RealtimeAlarmSource[] = isMultiSourceProps(props)
    ? props.sources
    : [{
        id: props.sourceId,
        profileId: props.profileId,
        deviceName: "",
        logs: props.logs ?? EMPTY_ALARM_LOGS,
        currentAlarm: props.currentAlarm ?? null,
        currentAlarms: props.currentAlarms,
      }];
  const [seenAlarmKeys, setSeenAlarmKeys] = useState<string[]>(() =>
    alarmSources.flatMap((source) => source.logs
      .filter((log) => log.level === "WARN" || log.level === "ERROR")
      .map((log) => `${source.id}:${log.id}`)),
  );
  const [activeAlarmKeys, setActiveAlarmKeys] = useState<string[]>([]);
  const [clearedAlarmKeys, setClearedAlarmKeys] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);
  const alarmTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const alarmHistory = useMemo(
    () => alarmSources.flatMap((source) => {
      const alarms = source.logs
        .filter((alarm) => (alarm.level === "WARN" || alarm.level === "ERROR")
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
    }),
    [alarmSources, clearedAlarmKeys],
  );
  const currentAlarms = useMemo(
    () => alarmSources.flatMap((source) => (source.currentAlarms ?? (source.currentAlarm ? [source.currentAlarm] : []))
      .filter((alarm) => alarm.alarmLifecycle === AlarmLifecycle.Active)
      .map((alarm) => ({
        key: `${source.id}:${alarm.id}`, profileId: source.profileId, sourceId: source.id,
        alarm, deviceName: source.deviceName, lifecycle: AlarmLifecycle.Active,
      }))),
    [alarmSources],
  );
  const timedActiveAlarms = activeAlarmKeys
    .map((key) => alarmHistory.find((entry) => entry.key === key))
    .filter((entry): entry is AlarmEntry => Boolean(entry));
  const { activeAlarms, shadowedEventKeys } = selectActiveAlarms(
    currentAlarms,
    timedActiveAlarms,
  );
  const shadowedEventKeySignature = shadowedEventKeys.join("\u0000");
  const displayedAlarmHistory = connectionAlarmHistory.update(alarmSources.map((source) => source.id), currentAlarms, alarmHistory);
  const warningAlarmCount = displayedAlarmHistory.filter((entry) => entry.alarm.level === "WARN").length;
  const errorAlarmCount = displayedAlarmHistory.filter((entry) => entry.alarm.level === "ERROR").length;

  useEffect(() => {
    const unseenAlarms = alarmHistory.filter((entry) => !seenAlarmKeys.includes(entry.key));
    const unseenAlarmKeys = unseenAlarms.map((entry) => entry.key);
    if (unseenAlarmKeys.length === 0) return;
    const nextActiveKeys = unseenAlarms
      .filter((entry) => entry.lifecycle === AlarmLifecycle.Transient)
      .slice(0, 3)
      .map((entry) => entry.key);
    setSeenAlarmKeys((current) => Array.from(new Set([...current, ...unseenAlarmKeys])));
    if (nextActiveKeys.length > 0) {
      setActiveAlarmKeys((current) => Array.from(new Set([...nextActiveKeys, ...current])).slice(0, 3));
    }
    nextActiveKeys.forEach((key) => {
      if (alarmTimersRef.current.has(key)) return;
      const timer = setTimeout(() => dismissAlarm(key), 3_000);
      alarmTimersRef.current.set(key, timer);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory]);

  useEffect(() => {
    if (shadowedEventKeySignature.length === 0) return;
    const shadowed = new Set(shadowedEventKeySignature.split("\u0000"));
    shadowed.forEach((key) => {
      const timer = alarmTimersRef.current.get(key);
      if (timer !== undefined) clearTimeout(timer);
      alarmTimersRef.current.delete(key);
    });
    setActiveAlarmKeys((current) => current.filter((key) => !shadowed.has(key)));
  }, [shadowedEventKeySignature]);

  useEffect(() => () => {
    alarmTimersRef.current.forEach((timer) => clearTimeout(timer));
    alarmTimersRef.current.clear();
  }, []);

  function dismissAlarm(key: string): void {
    const timer = alarmTimersRef.current.get(key);
    if (timer !== undefined) clearTimeout(timer);
    alarmTimersRef.current.delete(key);
    setActiveAlarmKeys((current) => current.filter((alarmKey) => alarmKey !== key));
  }

  function clearAlarm(key: string): void {
    connectionAlarmHistory.clear(displayedAlarmHistory.filter((entry) => entry.key === key));
    dismissAlarm(key);
    setClearedAlarmKeys((current) => Array.from(new Set([...current, key])));
  }

  function clearAllAlarms(): void {
    connectionAlarmHistory.clear(displayedAlarmHistory);
    alarmHistory.forEach((entry) => dismissAlarm(entry.key));
    setClearedAlarmKeys((current) => Array.from(new Set([...current, ...alarmHistory.map((entry) => entry.key)])));
    setActiveAlarmKeys([]);
    setAlarmHistoryOpen(false);
  }

  return (
    <>
      {activeAlarms.length > 0 && (
        <View className={`alarm-toast-region${anchoredNotifications ? " alarm-anchored-region" : ""}`} aria-live="assertive">
          {activeAlarms.map((entry) => (
            <View key={entry.key} className={`alarm-toast ${entry.alarm.level === "ERROR" ? "is-error" : "is-warning"}`}>
              <Text className="alarm-toast-level">{entry.alarm.level === "ERROR" ? "故障" : "警告"}</Text>
              {showDeviceName ? (
                <View className="alarm-toast-copy">
                  <Text className="alarm-toast-device">{entry.deviceName}</Text>
                  <Text className="alarm-toast-summary">{entry.alarm.summary}</Text>
                </View>
              ) : (
                <Text className="alarm-toast-summary">{entry.alarm.summary}</Text>
              )}
              {entry.lifecycle === AlarmLifecycle.Transient && (
                <Button className="alarm-toast-close" aria-label={`关闭提示：${entry.alarm.summary}`} onClick={() => dismissAlarm(entry.key)}>×</Button>
              )}
            </View>
          ))}
        </View>
      )}

      {displayedAlarmHistory.length > 0 && (
        <>
          {!anchoredNotifications && <View className="alarm-floating-spacer" aria-hidden="true" />}
          <View className="alarm-floating-shell">
            {alarmHistoryOpen && (
              <View className="alarm-history-panel surface" aria-label="本次连接故障与警告">
                <View className="alarm-history-heading">
                  <Text className="alarm-history-title">本次连接故障与警告</Text>
                  <Button className="alarm-clear-all" disabled={displayedAlarmHistory.length === 0} onClick={clearAllAlarms}>清除全部</Button>
                </View>
                <View className="alarm-history-list">
                  {displayedAlarmHistory.map((entry) => (
                    <View key={entry.key} className="alarm-history-row">
                      <View className="alarm-history-row-heading">
                        <Text className={`badge ${entry.alarm.level === "ERROR" ? "badge-error" : "badge-warning"}`}>{entry.alarm.level === "ERROR" ? "故障" : "警告"}</Text>
                        <Text className="alarm-history-event">{entry.alarm.event}</Text>
                        <Button className="alarm-clear-one" aria-label={`清除报警：${entry.alarm.summary}`} onClick={() => clearAlarm(entry.key)}>清除</Button>
                      </View>
                      {showDeviceName && <Text className="alarm-history-device">{entry.deviceName}</Text>}
                      <Text className="alarm-history-summary">{entry.alarm.summary}</Text>
                      <Text className="alarm-history-time">{entry.alarm.time}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
            <Button className="alarm-summary-button" aria-label={`显示本次连接报警，警告 ${warningAlarmCount} 条，故障 ${errorAlarmCount} 条`} onClick={() => setAlarmHistoryOpen((open) => !open)}>
              <Text className="badge badge-warning">警告 {warningAlarmCount}</Text>
              <Text className="badge badge-error">故障 {errorAlarmCount}</Text>
            </Button>
          </View>
        </>
      )}
    </>
  );
}
