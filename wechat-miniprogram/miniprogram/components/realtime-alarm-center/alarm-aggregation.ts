import type { AlarmLifecycle, MachineLog } from "../../services/types";

export type AlarmEntry = {
  key: string;
  profileId: number;
  sourceId: string;
  alarm: MachineLog;
  deviceName: string;
  lifecycle: AlarmLifecycle;
};

function alarmIdentity(entry: AlarmEntry): string {
  const code = entry.alarm.deviceEvent?.code;
  return code === undefined
    ? `${entry.profileId}:${entry.sourceId}:key:${entry.key}`
    : `${entry.profileId}:${entry.sourceId}:code:${code}`;
}

export type ActiveAlarmSelection = {
  activeAlarms: AlarmEntry[];
  shadowedEventKeys: string[];
};

export function selectActiveAlarms(
  currentAlarms: readonly AlarmEntry[],
  timedLogEvents: readonly AlarmEntry[],
  limit = 3,
): ActiveAlarmSelection {
  const seen = new Set<string>();
  const activeAlarms: AlarmEntry[] = [];
  const shadowedEventKeys: string[] = [];

  for (const entry of currentAlarms) {
    const identity = alarmIdentity(entry);
    if (seen.has(identity)) continue;
    seen.add(identity);
    activeAlarms.push(entry);
  }
  for (const entry of timedLogEvents) {
    const identity = alarmIdentity(entry);
    if (seen.has(identity)) {
      shadowedEventKeys.push(entry.key);
      continue;
    }
    seen.add(identity);
    activeAlarms.push(entry);
  }

  return { activeAlarms: activeAlarms.slice(0, limit), shadowedEventKeys };
}
