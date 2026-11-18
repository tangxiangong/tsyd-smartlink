import { logError, logRuntime } from "./runtime-log";
import type { RealtimeAlarmSource } from "./components/alarm-aggregation";
import { AlarmLifecycle, type MachineLog } from "./types";
import { defaultNotificationSettings, systemNotificationEnabled, type NotificationSettings } from "./notification-settings";

type Notification = { title: string; body: string };
type NotificationBackend = {
  available: () => boolean;
  granted: () => Promise<boolean>;
  request: () => Promise<string>;
  send: (notification: Notification) => void | Promise<void>;
};

export function createSystemNotifier(backend: NotificationBackend) {
  let permissionRequest: Promise<boolean> | undefined;
  let permissionRequested = false;
  return async (notification: Notification): Promise<void> => {
    if (!backend.available()) return;
    try {
      if (!await backend.granted()) {
        // Share an in-flight prompt, but never reuse an old grant after
        // permission is revoked. Failed requests remain retryable.
        if (!permissionRequest && permissionRequested) return;
        permissionRequest ??= backend.request().then((result) => {
          permissionRequested = true;
          logRuntime("notification.permission", { result });
          return result === "granted";
        }).finally(() => { permissionRequest = undefined; });
        if (!await permissionRequest) return;
      }
      await backend.send(notification);
      logRuntime("notification.submitted");
    } catch (error) {
      logError("notification.failed", error);
    }
  };
}

function identity(alarm: MachineLog): string {
  return `${alarm.deviceEvent?.code ?? alarm.id}:${alarm.level}`;
}

function isWarningOrError(alarm: MachineLog): boolean {
  return alarm.level === "ERROR" || alarm.level === "WARN";
}

/** Lives at App scope so page changes cannot replay or hide notifications. */
export class SystemAlarmTracker {
  private snapshot: readonly RealtimeAlarmSource[] | null = null;
  private sources = new Map<string, {
    logs: Set<string>;
    active: Set<string>;
    pendingEvents: Set<string>;
  }>();

  update(
    sources: readonly RealtimeAlarmSource[],
    settings: NotificationSettings = defaultNotificationSettings(),
  ): { deviceName: string; alarm: MachineLog }[] {
    // App supplies immutable, memoized snapshots. Preference changes must not
    // advance event/status correlation before another device snapshot arrives.
    if (this.snapshot === sources) return [];
    this.snapshot = sources;
    const connected = new Set(sources.map((source) => source.id));
    for (const id of this.sources.keys()) {
      if (!connected.has(id)) this.sources.delete(id);
    }
    const notifications: { deviceName: string; alarm: MachineLog }[] = [];
    for (const source of sources) {
      let previous = this.sources.get(source.id);
      if (!previous) {
        // Existing logs are history, but an already-active fault still matters.
        previous = { logs: new Set(source.logs.map((log) => log.id)), active: new Set(), pendingEvents: new Set() };
        this.sources.set(source.id, previous);
      }
      const current = (source.currentAlarms ?? (source.currentAlarm ? [source.currentAlarm] : []))
        .filter((alarm) => isWarningOrError(alarm) && alarm.alarmLifecycle === AlarmLifecycle.Active);
      const nextActive = new Set(current.map(identity));
      const pendingEvents = previous.pendingEvents;
      // Only correlate a preceding event with the next alarm snapshot. Keeping
      // unmatched events forever can hide a later, independent occurrence.
      previous.pendingEvents = new Set();
      const emitted = new Set<string>();
      for (const alarm of current) {
        const key = identity(alarm);
        if (!previous.active.has(key) && !pendingEvents.has(key) && !emitted.has(key)) {
          if (systemNotificationEnabled(settings, source.profileId, alarm.level)) {
            notifications.push({ deviceName: source.deviceName, alarm });
          }
          emitted.add(key);
        }
      }
      for (const alarm of source.logs) {
        if (previous.logs.has(alarm.id)) continue;
        previous.logs.add(alarm.id);
        if (!isWarningOrError(alarm) || alarm.alarmLifecycle !== AlarmLifecycle.Transient) continue;
        const key = identity(alarm);
        if (nextActive.has(key) || previous.active.has(key) || emitted.has(key)) continue;
        if (systemNotificationEnabled(settings, source.profileId, alarm.level)) {
          notifications.push({ deviceName: source.deviceName, alarm });
        }
        previous.pendingEvents.add(key);
      }
      previous.active = nextActive;
    }
    return notifications;
  }
}
