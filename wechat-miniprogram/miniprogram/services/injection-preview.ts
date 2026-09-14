import type { MachineLog, LogStorageInfo, DeviceSession } from "./types";
import { useEffect, useState } from "react";
import { emptyInjectionChannel, injectionRateLimit, type InjectionState, type InjectionChannel, type InjectionLive } from "../protocol/injection-protocol";

export const INJECTION_PREVIEW_ID = "local:injection-pump";
export const INJECTION_PREVIEW_PROFILE = {
  sessionId: INJECTION_PREVIEW_ID, address: INJECTION_PREVIEW_ID, trustedDeviceId: null,
  transport: "bluetooth" as const, alias: "3通道注射泵", advertisedName: "TS-1002CH",
  productNumber: "TS-1002CH", profileId: 3, firmware: "1.0.0", protocolVersion: "1.0",
};
const DEFAULT_RATE = 100;
const KVO_RATE = 1;
const BOLUS_RATE = 2500;
const PRIME_RATE = 600;
function previewRate(mode: number, special: number, syringeSize: number | null, currentRate = DEFAULT_RATE) {
  const limit = injectionRateLimit(mode, syringeSize) ?? BOLUS_RATE;
  const requested = special === 1 ? KVO_RATE : special === 2 ? BOLUS_RATE : special === 3 ? PRIME_RATE : currentRate;
  return Math.min(requested, limit);
}
export function createInjectionPreview(): InjectionState {
  return {
    status: { state: 1, channelCount: 3, runtimeSeconds: 600, batteryMv: 12100, faultCode: 0, chargeState: 1 },
    lastSync: "--",
    channels: [0, 1, 2].map((index): InjectionChannel => ({
      ...emptyInjectionChannel(), generation: 1, brand: "通盛易达", drug: "示例药物",
      live: { connected: true, installed: true, activated: true, mode: index === 1 ? 3 : index === 2 ? 5 : 0,
        state: 1, special: 0, alarm: 0, rate: index === 1 ? 6 : index === 2 ? 20 : 25,
        vtbi: 40, infused: 10, remaining: index === 1 ? 24000 : index === 2 ? 7200 : 5760,
        pressure: 12 + index * 7, pressureLimit: 80, syringeSize: 50, doseUnit: 6, concentrationUnit: 2 },
      mode: { alarmMask: 0, dose: 2, concentration: 1, weight: 60, interval: 600, intervalVolume: 5,
        stage: 1, stageCount: 3, doseUnit: 6, concentrationUnit: 2 },
      stages: [0, 1, 2].map((index) => ({ index, enabled: true, seconds: 1800, volume: 10, rate: 20 })),
    })),
  };
}

export function advanceInjectionPreview(state: InjectionState, seconds: number): InjectionState {
  if (!Number.isFinite(seconds) || seconds <= 0) return state;
  return { ...state, status: state.status ? { ...state.status, runtimeSeconds: state.status.runtimeSeconds + seconds } : null,
    channels: state.channels.map((channel, index) => {
      const live = channel.live;
      if (index >= (state.status?.channelCount ?? 0) || !live?.connected || !live.installed || live.state !== 1 || !live.rate || live.remaining == null) return channel;
      const elapsed = Math.min(seconds, live.remaining);
      const remainingByTime = Math.max(0, live.remaining - elapsed);
      const delivered = Math.min(live.vtbi ?? Number.POSITIVE_INFINITY, live.rate * elapsed / 3600);
      const vtbi = live.vtbi == null ? null : Math.max(0, live.vtbi - delivered);
      const remaining = vtbi === 0 ? 0 : remainingByTime;
      return { ...channel, live: { ...live, vtbi, infused: (live.infused ?? 0) + delivered,
        remaining, state: remaining === 0 || vtbi === 0 ? 0 : live.state } };
    }),
  };
}

export function patchInjectionPreview(state: InjectionState, index: number, patch: Partial<InjectionLive>): InjectionState {
  return { ...state, channels: state.channels.map((channel, i) => {
    if (i !== index || !channel.live) return channel;
    const live = { ...channel.live, ...patch };
    if (patch.mode != null || patch.special != null) {
      if (live.special === 2 && (live.mode === 5 || live.mode === 6)) live.special = 0;
      const currentRate = patch.special === 0 ? DEFAULT_RATE : channel.live.special === 0 ? channel.live.rate ?? DEFAULT_RATE : DEFAULT_RATE;
      live.rate = previewRate(live.mode, live.special, live.syringeSize, currentRate);
      live.remaining = live.rate > 0 && live.vtbi != null ? Math.round(live.vtbi / live.rate * 3600) : null;
    }
    return { ...channel, live };
  }) };
}

export function useInjectionPreview(enabled: boolean) {
  const [state, setState] = useState(createInjectionPreview);
  const [channel, setChannel] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let previous = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      const seconds = (now - previous) / 1000;
      previous = now;
      setState((current) => advanceInjectionPreview(current, seconds));
    }, 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  const count = state.status!.channelCount;
  return { state, channel, setChannel, count, model: `TS-1002${["A", "B", "C"][count - 1]}H`,
    setCount: (count: number) => { setChannel(0); setState((current) => ({ ...current, status: { ...current.status!, channelCount: count } })); },
    patch: (patch: Partial<InjectionLive>) => setState((current) => patchInjectionPreview(current, channel, patch)),
  };
}

export function createInjectionPreviewLogs(): MachineLog[] {
  const events = [
    ["信息", "系统", "设备开机", "设备自检完成"],
    ["信息", "注射", "开始注射", "通道 A 开始注射，速度 25 mL/h"],
    ["信息", "参数", "设置待入量", "通道 A 待入量设为 40 mL"],
    ["警告", "报警", "压力预报警", "通道 B 压力接近阻塞阈值"],
    ["信息", "注射", "暂停注射", "通道 A 暂停注射"],
    ["信息", "注射", "恢复注射", "通道 A 恢复注射"],
  ];
  return Array.from({ length: 36 }, (_, index) => {
    const event = events[index % events.length];
    return { id: `injection-preview-log-${index}`, date: "2026-09-12", time: `10:${String(index).padStart(2, "0")}:00`,
      level: event[0] === "警告" ? "WARN" : "INFO", module: event[1], event: event[2], summary: event[3], integrity: "需复核", source: "stored" };
  });
}

export const INJECTION_PREVIEW_STORAGE: LogStorageInfo = {
  online: true, mounted: true, hadWriteError: false, capacityBytes: 40000 * 52,
  totalRecords: 36, recordSlotSize: 52, totalDays: 1, moduleRecords: [],
};

export function createInjectionPreviewSession(): DeviceSession {
  return { profile: INJECTION_PREVIEW_PROFILE, connectionState: "connected", status: null, sample: null, targets: null,
    points: [], liveLogs: [], storedLogs: createInjectionPreviewLogs(), logStorage: INJECTION_PREVIEW_STORAGE,
    logStorageStatus: "ready", lastSync: "--", lastSampleAtMs: null, lastPulseOxSampleAtMs: null };
}
