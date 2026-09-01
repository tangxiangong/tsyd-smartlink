import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Text, View } from "@tarojs/components";
import type { MachineLog } from "../../services/types";
import "./realtime-alarm-center.css";

export type RealtimeAlarmSource = {
  id: string;
  deviceName: string;
  logs: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
};

type AlarmEntry = {
  key: string;
  alarm: MachineLog;
  deviceName: string;
  persistent: boolean;
};

type Props = {
  logs?: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
  sources?: readonly RealtimeAlarmSource[];
  showDeviceName?: boolean;
};

const EMPTY_ALARM_LOGS: readonly MachineLog[] = [];

export function RealtimeAlarmCenter({
  logs = EMPTY_ALARM_LOGS,
  currentAlarm = null,
  sources,
  showDeviceName = false,
}: Props) {
  const alarmSources = useMemo<readonly RealtimeAlarmSource[]>(
    () => sources ?? [{ id: "active-device", deviceName: "", logs, currentAlarm }],
    [currentAlarm, logs, sources],
  );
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
        .filter((alarm) => alarm.level === "WARN" || alarm.level === "ERROR")
        .map((alarm): AlarmEntry => ({
          key: `${source.id}:${alarm.id}`,
          alarm,
          deviceName: source.deviceName,
          persistent: false,
        }))
        .filter((entry) => !clearedAlarmKeys.includes(entry.key));
      const sourceCurrentAlarm = source.currentAlarm ?? null;
      const currentCode = sourceCurrentAlarm?.deviceEvent?.code;
      const hasCurrentEvent = currentCode !== undefined
        && alarms.some((entry) => entry.alarm.deviceEvent?.code === currentCode);
      return sourceCurrentAlarm && !hasCurrentEvent
        ? [{
            key: `${source.id}:${sourceCurrentAlarm.id}`,
            alarm: sourceCurrentAlarm,
            deviceName: source.deviceName,
            persistent: true,
          }, ...alarms]
        : alarms;
    }),
    [alarmSources, clearedAlarmKeys],
  );
  const currentAlarms = useMemo(
    () => alarmSources.flatMap((source) => source.currentAlarm
      ? [{
          key: `${source.id}:${source.currentAlarm.id}`,
          alarm: source.currentAlarm,
          deviceName: source.deviceName,
          persistent: true,
        }]
      : []),
    [alarmSources],
  );
  const currentAlarmKeys = new Set(currentAlarms.map((entry) => entry.key));
  const timedActiveAlarms = activeAlarmKeys
    .map((key) => alarmHistory.find((entry) => entry.key === key))
    .filter((entry): entry is AlarmEntry => Boolean(entry));
  const activeAlarms = [
    ...currentAlarms,
    /* 当前报警常驻；同码 LOG_EVENT 仍作为每周期一次的临时提醒叠放。 */
    ...timedActiveAlarms.filter((entry) => !currentAlarmKeys.has(entry.key)),
  ].slice(0, 3);
  const warningAlarmCount = alarmHistory.filter((entry) => entry.alarm.level === "WARN").length;
  const errorAlarmCount = alarmHistory.filter((entry) => entry.alarm.level === "ERROR").length;

  useEffect(() => {
    const unseenAlarms = alarmHistory.filter((entry) => !seenAlarmKeys.includes(entry.key));
    const unseenAlarmKeys = unseenAlarms.map((entry) => entry.key);
    if (unseenAlarmKeys.length === 0) return;
    const nextActiveKeys = unseenAlarms
      .filter((entry) => !entry.persistent)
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
    dismissAlarm(key);
    setClearedAlarmKeys((current) => Array.from(new Set([...current, key])));
  }

  function clearAllAlarms(): void {
    alarmHistory.forEach((entry) => dismissAlarm(entry.key));
    setClearedAlarmKeys((current) => Array.from(new Set([...current, ...alarmHistory.map((entry) => entry.key)])));
    setActiveAlarmKeys([]);
    setAlarmHistoryOpen(false);
  }

  return (
    <>
      {activeAlarms.length > 0 && (
        <View className="alarm-toast-region" aria-live="assertive">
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
              {!entry.persistent && (
                <Button className="alarm-toast-close" aria-label={`关闭提示：${entry.alarm.summary}`} onClick={() => dismissAlarm(entry.key)}>×</Button>
              )}
            </View>
          ))}
        </View>
      )}

      {alarmHistory.length > 0 && (
        <>
          <View className="alarm-floating-spacer" aria-hidden="true" />
          <View className="alarm-floating-shell">
            {alarmHistoryOpen && (
              <View className="alarm-history-panel surface" aria-label="本次连接故障与警告">
                <View className="alarm-history-heading">
                  <Text className="alarm-history-title">本次连接故障与警告</Text>
                  <Button className="alarm-clear-all" onClick={clearAllAlarms}>清除全部</Button>
                </View>
                <View className="alarm-history-list">
                  {alarmHistory.map((entry) => (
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
