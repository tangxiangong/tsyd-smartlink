import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Text, View } from "@tarojs/components";
import type { MachineLog } from "../../services/types";

export function RealtimeAlarmCenter({ logs }: { logs: readonly MachineLog[] }) {
  const alarms = useMemo(
    () => logs.filter((log) => log.level === "WARN" || log.level === "ERROR"),
    [logs],
  );
  const [seenAlarmIds, setSeenAlarmIds] = useState<string[]>(() => alarms.map((alarm) => alarm.id));
  const [activeAlarmIds, setActiveAlarmIds] = useState<string[]>([]);
  const [clearedAlarmIds, setClearedAlarmIds] = useState<string[]>([]);
  const [alarmHistoryOpen, setAlarmHistoryOpen] = useState(false);
  const alarmTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const alarmHistory = useMemo(
    () => alarms.filter((alarm) => !clearedAlarmIds.includes(alarm.id)),
    [alarms, clearedAlarmIds],
  );
  const activeAlarms = activeAlarmIds
    .map((id) => alarmHistory.find((alarm) => alarm.id === id))
    .filter((alarm): alarm is MachineLog => Boolean(alarm));
  const warningAlarmCount = alarmHistory.filter((alarm) => alarm.level === "WARN").length;
  const errorAlarmCount = alarmHistory.filter((alarm) => alarm.level === "ERROR").length;

  useEffect(() => {
    const unseenAlarmIds = alarmHistory
      .filter((alarm) => !seenAlarmIds.includes(alarm.id))
      .map((alarm) => alarm.id);
    if (unseenAlarmIds.length === 0) return;
    const nextActiveIds = unseenAlarmIds.slice(0, 3);
    setSeenAlarmIds((current) => Array.from(new Set([...current, ...unseenAlarmIds])));
    setActiveAlarmIds((current) => Array.from(new Set([...nextActiveIds, ...current])).slice(0, 3));
    nextActiveIds.forEach((id) => {
      if (alarmTimersRef.current.has(id)) return;
      const timer = setTimeout(() => dismissAlarm(id), 3_000);
      alarmTimersRef.current.set(id, timer);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alarmHistory, seenAlarmIds]);

  useEffect(() => () => {
    alarmTimersRef.current.forEach((timer) => clearTimeout(timer));
    alarmTimersRef.current.clear();
  }, []);

  function dismissAlarm(id: string): void {
    const timer = alarmTimersRef.current.get(id);
    if (timer !== undefined) clearTimeout(timer);
    alarmTimersRef.current.delete(id);
    setActiveAlarmIds((current) => current.filter((alarmId) => alarmId !== id));
  }

  function clearAlarm(id: string): void {
    dismissAlarm(id);
    setClearedAlarmIds((current) => Array.from(new Set([...current, id])));
  }

  function clearAllAlarms(): void {
    alarmHistory.forEach((alarm) => dismissAlarm(alarm.id));
    setClearedAlarmIds((current) => Array.from(new Set([...current, ...alarmHistory.map((alarm) => alarm.id)])));
    setActiveAlarmIds([]);
    setAlarmHistoryOpen(false);
  }

  return (
    <>
      {activeAlarms.length > 0 && (
        <View className="alarm-toast-region" aria-live="assertive">
          {activeAlarms.map((alarm) => (
            <View key={alarm.id} className={`alarm-toast ${alarm.level === "ERROR" ? "is-error" : "is-warning"}`}>
              <Text className="alarm-toast-level">{alarm.level === "ERROR" ? "故障" : "警告"}</Text>
              <Text className="alarm-toast-summary">{alarm.summary}</Text>
              <Button className="alarm-toast-close" aria-label={`关闭提示：${alarm.summary}`} onClick={() => dismissAlarm(alarm.id)}>×</Button>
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
                  {alarmHistory.map((alarm) => (
                    <View key={alarm.id} className="alarm-history-row">
                      <View className="alarm-history-row-heading">
                        <Text className={`badge ${alarm.level === "ERROR" ? "badge-error" : "badge-warning"}`}>{alarm.level === "ERROR" ? "故障" : "警告"}</Text>
                        <Text className="alarm-history-event">{alarm.event}</Text>
                        <Button className="alarm-clear-one" aria-label={`清除报警：${alarm.summary}`} onClick={() => clearAlarm(alarm.id)}>清除</Button>
                      </View>
                      <Text className="alarm-history-summary">{alarm.summary}</Text>
                      <Text className="alarm-history-time">{alarm.time}</Text>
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
