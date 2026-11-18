import { connectionAlarmHistory } from "../components/alarm-aggregation";
import type { DeviceEvent, DeviceModule, DeviceSession } from "./types";
import type { DeviceRegistry } from "./registry";

export function createDeviceSession(profile: DeviceSession["profile"], registry: DeviceRegistry<DeviceModule>): DeviceSession {
  connectionAlarmHistory.reset(profile.sessionId);
  const module = registry.resolve(profile);
  if (!module || profile.transport === "serial") {
    return {
      profile,
      moduleId: module?.id ?? "unsupported",
      connectionState: "connected",
      moduleState: null,
      summary: { runState: "unknown", batteryPercent: null, alarmCount: 0, lastSync: "--" },
    };
  }

  const initial = module.createInitialState();
  return {
    profile,
    moduleId: module.id,
    connectionState: "connected",
    moduleState: initial.state,
    summary: initial.summary,
  };
}

export function reduceDeviceSession(session: DeviceSession, event: DeviceEvent, registry: DeviceRegistry<DeviceModule>): DeviceSession {
  const module = registry.byId(session.moduleId);
  if (!module) return session;
  const update = module.reduce(session.moduleState, event);
  return { ...session, moduleState: update.state, summary: update.summary };
}

export function refreshDeviceSession(
  session: DeviceSession,
  receivedAt: Date,
  registry: DeviceRegistry<DeviceModule>,
): DeviceSession {
  const module = registry.byId(session.moduleId);
  if (!module?.refresh) return session;
  const update = module.refresh(session.moduleState, receivedAt);
  if (update.state === session.moduleState) return session;
  return { ...session, moduleState: update.state, summary: update.summary };
}
