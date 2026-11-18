import { platform, Storage } from "nsh";
import { SmartLink } from "tsyd-smartlink/native";
import {
  createLogExportReservations, LOG_EXPORT_STORAGE_PREFIX, loadLogExportCheckpoint, logExportCheckpointStorageKey,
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

/** 从 NSH 持久化存储预加载导出断点，供断线事件同步判断会话是否需要保留。 */
export function createCheckpoints() {
  const cache = new Map<string, LogExportCheckpoint>();
  const listeners = new Set<() => void>();
  const reserve = createLogExportReservations(() => cache.values(), async path => {
    const key = await SmartLink.logExportPathKey(path);
    return platform.os === "macos" ? key.normalize("NFC") : key;
  });
  let initialized = false;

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

  return {
    async initialize() {
      const keys = (await Storage.keys()).filter(key => key.startsWith(LOG_EXPORT_STORAGE_PREFIX));
      for (const key of keys) {
        const item = await Storage.getItem(key);
        if (item === null) continue;
        let deviceKey: string;
        try {
          deviceKey = decodeURIComponent(key.slice(LOG_EXPORT_STORAGE_PREFIX.length));
        } catch {
          continue;
        }
        const saved = loadLogExportCheckpoint(deviceKey, { getItem: () => item });
        if (saved) cache.set(deviceKey, saved);
      }
      initialized = true;
    },
    read(profile: DeviceProfile) {
      return readKey(logExportDeviceKey(exportContext(profile)));
    },
    readKey,
    reserve(deviceKey: string) {
      if (!initialized) throw new Error("日志导出断点加载失败");
      return reserve(deviceKey);
    },
    async save(checkpoint: LogExportCheckpoint) {
      const key = logExportCheckpointStorageKey(checkpoint.deviceKey);
      const value = serializeLogExportCheckpoint(checkpoint);
      await Storage.setItem(key, value);
      cache.set(checkpoint.deviceKey, checkpoint);
      notify();
    },
    async clear(deviceKey: string) {
      const key = logExportCheckpointStorageKey(deviceKey);
      await Storage.removeItem(key);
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
