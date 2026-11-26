import { isCprStatusAlarm } from "../cpr-faults";
import { AlarmLifecycle, type MachineLog } from "../types";

export type RealtimeAlarmSource = {
  id: string;
  profileId: number;
  deviceName: string;
  logs: readonly MachineLog[];
  currentAlarm?: MachineLog | null;
  currentAlarms?: readonly MachineLog[];
};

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
    // A queued/reminder log is history, not evidence that a reset alarm is active.
    const code = entry.alarm.deviceEvent?.code;
    if (entry.profileId === 1 && code !== undefined && isCprStatusAlarm(code)) {
      shadowedEventKeys.push(entry.key);
      continue;
    }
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


type SourceHistory = {
  active: Set<string>;
  events: Map<string, AlarmEntry>;
  snapshots: AlarmEntry[];
  cleared: Set<string>;
  serial: number;
};

/** Connection history survives device resets and page changes, not reconnection. */
export class ConnectionAlarmHistory {
  private sources = new Map<string, SourceHistory>();

  reset(sourceId: string): void {
    this.sources.delete(sourceId);
  }

  clear(entries: readonly AlarmEntry[]): void {
    for (const entry of entries) {
      this.sources.get(entry.sourceId)?.cleared.add(entry.key);
    }
  }

  update(sourceIds: readonly string[], current: readonly AlarmEntry[], events: readonly AlarmEntry[]): AlarmEntry[] {
    return sourceIds.flatMap((sourceId) => {
      let history = this.sources.get(sourceId);
      if (!history) {
        history = { active: new Set(), events: new Map(), snapshots: [], cleared: new Set(), serial: 0 };
        this.sources.set(sourceId, history);
      }
      const recorded = events.filter((entry) => entry.sourceId === sourceId);
      const newEvents = recorded.filter((entry) => !history.events.has(entry.key));
      for (const event of [...newEvents].reverse()) {
        history.events.set(event.key, event);
        // Replace one locally observed occurrence with its device event.
        // Later periodic events remain separate records.
        const index = history.snapshots.findIndex((entry) => alarmIdentity(entry) === alarmIdentity(event));
        if (index >= 0) {
          if (history.cleared.has(history.snapshots[index]!.key)) history.cleared.add(event.key);
          history.snapshots.splice(index, 1);
        }
      }
      const active = current.filter((entry) => entry.sourceId === sourceId);
      const nextActive = new Set<string>();
      for (const entry of active) {
        const identity = alarmIdentity(entry);
        if (!nextActive.has(identity) && !history.active.has(identity)
            && !newEvents.some((event) => alarmIdentity(event) === identity)) {
          const key = `${sourceId}:observed-alarm-${++history.serial}`;
          history.snapshots.unshift({
            ...entry, key, lifecycle: AlarmLifecycle.Transient,
            alarm: { ...entry.alarm, id: key, alarmLifecycle: AlarmLifecycle.Transient },
          });
        }
        nextActive.add(identity);
      }
      history.active = nextActive;
      return [...history.snapshots, ...Array.from(history.events.values()).reverse()].filter((entry) => !history.cleared.has(entry.key));
    });
  }
}

export const connectionAlarmHistory = new ConnectionAlarmHistory();
