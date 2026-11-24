import { platform, Storage } from "nsh";
import { DesktopCheckpoints, SmartLink, type DesktopCheckpointLock } from "tsyd-smartlink/native";
import {
  createLogExportReservations, LOG_EXPORT_STORAGE_PREFIX, loadStoredLogExportCheckpoint, logExportCheckpointStorageKey,
  logExportDeviceKey, serializeLogExportCheckpoint, type LogExportCheckpoint,
} from "./lib/log-export-checkpoint";
import type { DeviceProfile } from "./lib/device-kernel/types";
import { logError } from "./lib/runtime-log";

export function exportContext(profile: DeviceProfile) {
  return {
    deviceAlias: profile.alias,
    productNumber: profile.productNumber,
    advertisedName: profile.advertisedName,
    profileId: profile.profileId,
    transport: profile.transport,
    address: profile.address,
    firmware: profile.firmware,
    protocolVersion: profile.protocolVersion,
  };
}

/** 预加载持久化断点，供断线事件同步判断会话是否需要保留。 */
export function createCheckpoints() {
  const cache = new Map<string, LogExportCheckpoint>();
  const desktopLocks = new Map<string, DesktopCheckpointLock>();
  const listeners = new Set<() => void>();
  const desktop = platform.os === "macos" || platform.os === "windows" || platform.os === "linux";
  const needsNewFile = (value: LogExportCheckpoint) => desktop && value.overwrite === undefined;
  const reserve = createLogExportReservations(() => cache.values(), async path => {
    const key = await SmartLink.logExportPathKey(path);
    return platform.os === "macos" ? key.normalize("NFC") : key;
  });
  let initialized = false;
  let initialization: Promise<void> | undefined;

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch (cause) {
        logError("export.checkpoint.observer.failed", cause);
      }
    }
  }

  function readKey(deviceKey: string) {
    return cache.get(deviceKey) ?? null;
  }

  function requireDesktopLock(deviceKey: string) {
    const lock = desktopLocks.get(deviceKey);
    if (!lock) throw new Error("Log export checkpoint lock is released");
    return lock;
  }

  async function load() {
    if (desktop) {
      for (const { key, value } of await DesktopCheckpoints.read()) {
        const saved = loadStoredLogExportCheckpoint(key, value);
        if (saved) cache.set(saved.deviceKey, saved);
      }
    } else {
      const keys = (await Storage.keys()).filter(key => key.startsWith(LOG_EXPORT_STORAGE_PREFIX));
      for (const key of keys) {
        const value = await Storage.getItem(key);
        const saved = value === null ? null : loadStoredLogExportCheckpoint(key, value);
        if (saved) cache.set(saved.deviceKey, saved);
      }
    }
    initialized = true;
  }

  function initialize() {
    return initialization ??= load().catch(error => {
      initialization = undefined;
      throw error;
    });
  }

  return {
    initialize,
    read(profile: DeviceProfile) {
      return readKey(logExportDeviceKey(exportContext(profile)));
    },
    readKey,
    needsNewFile,
    async reserve(deviceKey: string) {
      if (desktop && !initialized) await initialize();
      if (!initialized) throw new Error("日志导出断点加载失败");
      const lease = reserve(deviceKey);
      if (!desktop) return lease;
      let lock: DesktopCheckpointLock | undefined;
      try {
        const key = logExportCheckpointStorageKey(deviceKey);
        const diskLock = await DesktopCheckpoints.lock(key);
        lock = diskLock;
        const value = diskLock.savedValue();
        const saved = value === null ? null : loadStoredLogExportCheckpoint(key, value);
        const wasSaved = cache.has(deviceKey);
        if (saved) cache.set(deviceKey, saved);
        else cache.delete(deviceKey);
        desktopLocks.set(deviceKey, diskLock);
        if (wasSaved !== (saved !== null)) notify();
        return {
          ...lease,
          release() {
            desktopLocks.delete(deviceKey);
            diskLock.release();
            lease.release();
          },
        };
      } catch (error) {
        lock?.release();
        lease.release();
        throw error;
      }
    },
    async save(checkpoint: LogExportCheckpoint) {
      const value = serializeLogExportCheckpoint(checkpoint);
      if (desktop) await requireDesktopLock(checkpoint.deviceKey).write(value);
      else await Storage.setItem(logExportCheckpointStorageKey(checkpoint.deviceKey), value);
      cache.set(checkpoint.deviceKey, checkpoint);
      notify();
    },
    async clear(deviceKey: string) {
      if (desktop) await requireDesktopLock(deviceKey).write(null);
      else await Storage.removeItem(logExportCheckpointStorageKey(deviceKey));
      cache.delete(deviceKey);
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type Checkpoints = ReturnType<typeof createCheckpoints>;
