import { cleanup, computed, effect, signal, type Accessor } from "nsh";
import { exportContext, type Checkpoints } from "../checkpoints";
import { logError, logRuntime } from "../lib/runtime-log";
import { listenSerialConnection } from "../lib/serial-client";
import { decodeInjectionFrame, decodeInjectionLogFrame } from "../lib/injection-protocol";
import {
  getBleStatus,
  listenBleConnectionState,
  listenBleLogEvent,
  listenBleStatus,
  listenBleStreamSample,
  listenBleTargets,
} from "../lib/ble-client";
import { ConnectionAttemptEvents } from "../lib/connection-attempt-events";
import {
  getWifiStatus,
  listenWifiConnectionState,
  listenWifiLogEvent,
  listenWifiStatus,
  listenWifiStreamSample,
  listenWifiTargets,
  startWifiStream,
} from "../lib/wifi-client";
import { reduceDeviceSession, refreshDeviceSession } from "../lib/device-kernel/session";
import type { DeviceEvent, DeviceProfile, DeviceSession } from "../lib/device-kernel/types";
import { deviceRegistry } from "../lib/device-kernel";
import { listen } from "../lib/runtime-host";
import { logExportDeviceKey } from "../lib/log-export-checkpoint";
import { cprPulseOxReadings } from "../lib/device-modules/cpr-state";
import {
  decodeInfusionFrame, decodeInfusionLogFrame, INFUSION_STREAM_SAMPLE_OPCODE, type DeviceFrameEvent,
} from "../lib/infusion-protocol";
import { translate, type Locale } from "../lib/i18n";
import { beginSessionClose, resolveSessionDisconnectMessage, type PendingSessionClose } from "../lib/session-close";
import { recordUiErrorDiagnosticEvent, recordWifiSampleDiagnosticEvent } from "../lib/commands";
import { reduceWifiConnectionState } from "../lib/wifi-connection-state";
import { WifiStreamHealth } from "../lib/wifi-stream-health";
import { InfusionStatusPoller } from "../lib/infusion-status-poller";
import { isBleConnectionTerminalState, type LogStorageInfo, type SessionCloseReason } from "../lib/types";

type SessionObservers = {
  clearActiveSession(sessionId: string): void;
  refreshDevices(): Promise<void>;
  reportSessionError(message: string, context: "bluetoothConnect" | "wifiConnect"): void;
};

const profileLogExportDeviceKey = (profile: DeviceProfile) => logExportDeviceKey(exportContext(profile));

function upsertSession(sessions: DeviceSession[], session: DeviceSession) {
  const index = sessions.findIndex((item) => item.profile.sessionId === session.profile.sessionId);
  if (index < 0) return [...sessions, session];
  return sessions.map((item, itemIndex) => itemIndex === index ? session : item);
}

/** 汇总桌面会话视图并管理其事件订阅、轮询和断线清理。 */
export function createWorkspaceSessions(locale: Accessor<Locale>, checkpoints: Checkpoints) {
  const hasCheckpoint = (profile: DeviceProfile) => checkpoints.read(profile) !== null;
  const sessions = signal<DeviceSession[]>([]);
  const visibleSessions = computed(() => sessions().filter(session => session.connectionState !== "disconnected"));
  const allAlarmSources = computed(() => {
    return visibleSessions().filter(session => session.profile.transport !== "serial").map((session) => {
      const module = deviceRegistry.byId(session.moduleId);
      const snapshot = module?.alarms?.(session.moduleState, locale()) ?? {
        logs: module?.logs(session.moduleState) ?? [],
        currentAlarm: null,
      };
      return {
        id: session.profile.sessionId,
        profileId: session.profile.profileId,
        deviceName: session.profile.alias,
        ...snapshot,
      };
    });
  });
  const sessionNotice = signal("");
  const knownSessionIds = new Set<string>();
  const connectionAttemptEvents = new ConnectionAttemptEvents<DeviceEvent>();
  const wifiStreamHealth = new WifiStreamHealth();
  const infusionStatusPoller = new InfusionStatusPoller(
    (profile) => profile.transport === "wifi"
      ? getWifiStatus(profile.address)
      : getBleStatus(profile.address),
    (error, profile) => {
      void recordUiErrorDiagnosticEvent(
        profile.transport === "wifi" ? "wifiConnect" : "bluetoothConnect",
        error,
      );
    },
  );
  const wifiPulseOxTrace = new Map<string, string>();
  const displayedPulseOx = new Map<string, ReturnType<typeof cprPulseOxReadings>>();
  const pendingSessionClose = new Map<string, PendingSessionClose>();

  function dispatch(sessionId: string, event: DeviceEvent) {
    if (connectionAttemptEvents.capture(sessionId, event)) return true;
    if (!knownSessionIds.has(sessionId)) {
      return false;
    }
    sessions.update((current) => current.map((session) => session.profile.sessionId === sessionId ? reduceDeviceSession(session, event, deviceRegistry) : session));
    return true;
  }

  function loadLogStorageInto(
    sessionId: string,
    load: () => Promise<LogStorageInfo>,
  ) {
    dispatch(sessionId, {
      type: "log-storage",
      payload: { status: "loading", info: null },
      receivedAt: new Date(),
    });
    void load()
      .then((info) => dispatch(sessionId, {
        type: "log-storage",
        payload: { status: "ready", info },
        receivedAt: new Date(),
      }))
      .catch((error) => {
        void recordUiErrorDiagnosticEvent("logStorage", error);

        dispatch(sessionId, {
          type: "log-storage",
          payload: { status: "failed", info: null },
          receivedAt: new Date(),
        });
      });
  }

  // 握手期间收到的帧先缓存。会话建立后按原始顺序补入，首批状态随设备页一起出现。
  function registerSession(session: DeviceSession, generation: number) {
    const sessionId = session.profile.sessionId;
    knownSessionIds.add(sessionId);
    infusionStatusPoller.register(session.profile, Date.now());
    const pending = connectionAttemptEvents.commit(sessionId, generation);
    const hydrated = pending.reduce(
      (current, event) => reduceDeviceSession(current, event, deviceRegistry),
      session,
    );
    const connectedDeviceKey = profileLogExportDeviceKey(hydrated.profile);
    sessions.update((current) => upsertSession(
      current.filter((item) => (
        item.profile.sessionId === sessionId ||
        item.connectionState !== "disconnected" ||
        profileLogExportDeviceKey(item.profile) !== connectedDeviceKey
      )),
      hydrated,
    ));
  }

  function unregisterSession(sessionId: string) {
    infusionStatusPoller.remove(sessionId);
    knownSessionIds.delete(sessionId);
    connectionAttemptEvents.remove(sessionId);
    wifiStreamHealth.remove(sessionId);
    wifiPulseOxTrace.delete(sessionId);
    displayedPulseOx.delete(sessionId);
    pendingSessionClose.delete(sessionId);
  }

  function sessionCloseText(reason: SessionCloseReason | null | undefined, closing: boolean) {
    switch (reason) {
      case "shutdown": return translate(locale(), "connection.sessionClosed.shutdown");
      case "bluetoothDisabled": return translate(locale(), "connection.sessionClosed.bluetoothDisabled");
      case "wifiDisabled": return translate(locale(), "connection.sessionClosed.wifiDisabled");
      case "radioRestart": return translate(locale(), "connection.sessionClosed.radioRestart");
      case "linkLost": return translate(locale(), "connection.sessionClosed.linkLost");
      default: return translate(locale(), closing ? "connection.sessionClosing" : "connection.sessionClosed");
    }
  }

  function noteRemoteClosing(
    sessionId: string,
    reason: SessionCloseReason | null | undefined,
  ) {
    infusionStatusPoller.remove(sessionId);
    const resolvedMessage = sessionCloseText(reason, true);
    pendingSessionClose.set(
      sessionId,
      beginSessionClose(resolvedMessage),
    );
    sessionNotice.set(resolvedMessage);
  }

  // 断线后保留有导出断点的会话，使导出面板仍可显示并执行清理。
  function removeSession(sessionId: string) {
    unregisterSession(sessionId);
    sessions.update((current) => current.flatMap((session) => {
      if (session.profile.sessionId !== sessionId) return [session];
      return hasCheckpoint(session.profile)
        ? [{ ...session, connectionState: "disconnected" as const }]
        : [];
    }));
  }

  function restartWifiStreamIfDue(sessionId: string, endpoint: string | null) {
    if (endpoint === null) return;
    void startWifiStream(endpoint)
      .catch((error) => {
        void recordUiErrorDiagnosticEvent("wifiConnect", error);
      })
      .finally(() => wifiStreamHealth.finishRestart(sessionId));
  }

  function observe({ clearActiveSession, refreshDevices, reportSessionError }: SessionObservers) {
    function terminateRemoteSession(
      sessionId: string,
      reason: SessionCloseReason | null | undefined,
    ) {
      const pendingClose = pendingSessionClose.get(sessionId);
      const resolvedMessage = resolveSessionDisconnectMessage(
        pendingClose,
        sessionCloseText(reason, false),
      );
      removeSession(sessionId);
      clearActiveSession(sessionId);
      sessionNotice.set(resolvedMessage);
      void refreshDevices();
    }

    effect(() => {
      let disposed = false;
      const unlisteners: Array<() => void> = [];
      async function subscribe() {
        try {
          const listeners = await Promise.all([
            listen<DeviceFrameEvent>("device-frame", ({ payload }) => {
              const injection = decodeInjectionFrame(payload);
              if (injection) {
                const receivedAt = new Date();
                const routed = dispatch(payload.sessionId, { type: "injection", payload: injection, receivedAt });
                if (routed && payload.opcode === INFUSION_STREAM_SAMPLE_OPCODE)
                  wifiStreamHealth.observeSample(payload.sessionId, receivedAt.getTime());
              }
              const decoded = decodeInfusionFrame(payload);
              if (decoded) {
                const receivedAt = new Date();
                const routed = dispatch(payload.sessionId, {
                  type: "infusion",
                  payload: decoded,
                  receivedAt,
                });
                // 输液泵样本走通用帧事件，也必须更新推流健康状态。
                if (routed && payload.opcode === INFUSION_STREAM_SAMPLE_OPCODE) {
                  wifiStreamHealth.observeSample(payload.sessionId, receivedAt.getTime());
                }
              }
              const log = decodeInjectionLogFrame(payload, payload.sessionId) ?? decodeInfusionLogFrame(payload);
              if (log) dispatch(payload.sessionId, { type: "log", payload: log, receivedAt: new Date() });
            }),
            listenBleStatus((payload) => {
              const receivedAt = new Date();
              if (!dispatch(payload.sessionId, { type: "status", payload, receivedAt })) return;
              const endpoint = wifiStreamHealth.observeStatus(
                payload.sessionId,
                receivedAt.getTime(),
              );
              restartWifiStreamIfDue(payload.sessionId, endpoint);
            }),
            listenBleTargets((payload) => dispatch(payload.sessionId, { type: "targets", payload, receivedAt: new Date() })),
            listenBleStreamSample((payload) => {
              const receivedAt = new Date();
              if (!dispatch(payload.sessionId, { type: "sample", payload, receivedAt })) return;
              wifiStreamHealth.observeSample(payload.sessionId, receivedAt.getTime());
            }),
            listenBleLogEvent((payload) => dispatch(payload.sessionId, { type: "log", payload, receivedAt: new Date() })),
            listenWifiStatus((payload) => {
              const receivedAt = new Date();
              if (!dispatch(payload.sessionId, { type: "status", payload, receivedAt })) return;
              const endpoint = wifiStreamHealth.observeStatus(
                payload.sessionId,
                receivedAt.getTime(),
              );
              restartWifiStreamIfDue(payload.sessionId, endpoint);
            }),
            listenWifiTargets((payload) => dispatch(payload.sessionId, { type: "targets", payload, receivedAt: new Date() })),
            listenWifiStreamSample((payload) => {
              const receivedAt = new Date();
              const routed = dispatch(payload.sessionId, { type: "sample", payload, receivedAt });
              const signature = `${payload.spo2Percent ?? "null"}:${payload.pulseRateBpm ?? "null"}:${routed}`;
              if (wifiPulseOxTrace.get(payload.sessionId) !== signature) {
                wifiPulseOxTrace.set(payload.sessionId, signature);
                void recordWifiSampleDiagnosticEvent({
                  sessionId: payload.sessionId,
                  stage: "received",
                  routed,
                  spo2Percent: payload.spo2Percent,
                  pulseRateBpm: payload.pulseRateBpm,
                });
              }
              if (!routed) return;
              wifiStreamHealth.observeSample(payload.sessionId, receivedAt.getTime());
            }),
            listenWifiLogEvent((payload) => dispatch(payload.sessionId, { type: "log", payload, receivedAt: new Date() })),
            listenBleConnectionState((event) => {
              if (!event.peripheralId) return;
              const sessionId = `ble:${event.peripheralId}`;
              if (event.state === "closing") {
                if (knownSessionIds.has(sessionId)) {
                  noteRemoteClosing(sessionId, event.reason);
                }
                return;
              }
              if (isBleConnectionTerminalState(event.state)) {
                if (!knownSessionIds.has(sessionId)) return;
                terminateRemoteSession(sessionId, event.reason);
                return;
              }
              sessions.update((current) => current.map((session) => session.profile.sessionId === sessionId ? {
                ...session,
                connectionState:
                  event.state === "error" ? "failed" : event.state === "closing" ? session.connectionState : event.state,
              } : session));
              if (event.state === "error") {
                reportSessionError(event.message ?? "Bluetooth session error", "bluetoothConnect");
              }
            }),
            listenWifiConnectionState((event) => {
              if (!event.endpoint) return;
              const sessionId = `wifi:${event.endpoint}`;
              if (event.state === "closing") {
                if (knownSessionIds.has(sessionId)) {
                  noteRemoteClosing(sessionId, event.reason);
                }
                return;
              }
              if (event.state === "disconnected") {
                if (!knownSessionIds.has(sessionId)) return;
                terminateRemoteSession(sessionId, event.reason);
                return;
              }
              sessions.update((current) => current.map((session) => session.profile.sessionId === sessionId ? {
                ...session,
                connectionState: reduceWifiConnectionState(session.connectionState, event),
              } : session));
              if (event.state === "warning") {
                logRuntime("telemetry.frame.ignored", { message: event.message }, { sessionId, transport: "wifi" }, "WARN");
                return;
              }
              if (event.state === "error") {
                reportSessionError(event.message ?? "Wi-Fi session error", "wifiConnect");
              }
            }),
          ]);
          if (disposed) listeners.forEach((unlisten) => unlisten());
          else unlisteners.push(...listeners);
        } catch (error) {
          void recordUiErrorDiagnosticEvent("general", error);
        }
      }
      void subscribe();
      return () => {
        disposed = true;
        unlisteners.forEach((unlisten) => unlisten());
      };
    });

    effect(() => {
      for (const session of sessions()) {
        if (session.profile.transport !== "wifi") continue;
        const sessionId = session.profile.sessionId;
        const previous = displayedPulseOx.get(sessionId);
        const current = cprPulseOxReadings(session.moduleState);
        displayedPulseOx.set(sessionId, current);
        if (previous !== undefined && previous !== null && current === null) {
          void recordWifiSampleDiagnosticEvent({
            sessionId,
            stage: "stale-cleared",
            spo2Percent: previous.spo2Percent,
            pulseRateBpm: previous.pulseRateBpm,
          });
        }
      }
    });

    effect(() => {
      const timer = setInterval(() => {
        const receivedAt = new Date();
        infusionStatusPoller.poll(receivedAt.getTime());
        for (const sessionId of knownSessionIds) {
          restartWifiStreamIfDue(
            sessionId,
            wifiStreamHealth.poll(sessionId, receivedAt.getTime()),
          );
        }
        sessions.update((current) => {
          const next = current.map(session => session.profile.transport === "wifi"
            ? refreshDeviceSession(session, receivedAt, deviceRegistry)
            : session);
          return next.some((session, index) => session !== current[index]) ? next : current;
        });
      }, 500);
      return () => clearInterval(timer);
    });

    effect(() => {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      void listenSerialConnection(sessionId => {
        if (!knownSessionIds.has(sessionId)) return;
        terminateRemoteSession(sessionId, "linkLost");
      }).then(fn => {
        if (disposed) fn();
        else unlisten = fn;
      }).catch(error => logError("serial.listener.failed", error));
      return () => { disposed = true; unlisten?.(); };
    });

    cleanup(checkpoints.subscribe(() => {
      sessions.update(current => {
        const next = current.filter(session => session.connectionState !== "disconnected" || hasCheckpoint(session.profile));
        return next.length === current.length ? current : next;
      });
    }));
    effect(() => {
      if (!sessionNotice()) return;
      const timer = setTimeout(() => sessionNotice.set(""), 4000);
      return () => clearTimeout(timer);
    });
  }

  return {
    sessions, visibleSessions, allAlarmSources, sessionNotice,
    knownSessionIds, connectionAttemptEvents, wifiStreamHealth, infusionStatusPoller,
    registerSession, removeSession, unregisterSession, loadLogStorageInto, observe,
  };
}
