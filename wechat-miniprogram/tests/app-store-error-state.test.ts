import assert from "node:assert/strict";
import test from "node:test";
import {
  addSession,
  getAlarmCount,
  getAppSnapshot,
  reduceSessionStatus,
  reduceTransportErrorState,
  removeSession,
  sessionDisconnectNotice,
  setSessionLogStorage,
} from "../miniprogram/state/app-store";
import { AlarmLifecycle, type AppSnapshot, type DeviceSession } from "../miniprogram/services/types";

function connectedSession(sessionId: string): DeviceSession {
  return {
    connectionId: 1,
    profile: {
      sessionId,
      transport: "bluetooth",
      address: "AA:BB:CC",
      alias: "急救设备",
      advertisedName: "TS-3003E",
      protocolVersion: "1.0",
      profileId: 1,
      firmware: "1.0.0",
      productNumber: "TS-3003E",
    },
    connectionState: "connected",
    status: null,
    sample: null,
    targets: null,
    points: [],
    liveLogs: [],
    storedLogs: [],
    logStorage: null,
    logStorageStatus: "ready",
    lastSync: "--",
    lastSampleAtMs: null,
    lastPulseOxSampleAtMs: null,
  };
}

test("a storage reply from an old connection cannot change a reconnected session", () => {
  const { profile } = connectedSession("ble:log-storage-reconnect");
  addSession(profile);
  try {
    const first = getAppSnapshot().sessions.find((session) => session.profile.sessionId === profile.sessionId);
    assert.ok(first);
    addSession({ ...profile });
    const second = getAppSnapshot().sessions.find((session) => session.profile.sessionId === profile.sessionId);
    assert.ok(second);
    assert.notEqual(first.connectionId, second.connectionId);
    assert.equal(setSessionLogStorage(first.connectionId, "failed"), false);
    assert.equal(getAppSnapshot().sessions.find((session) => session.connectionId === second.connectionId)?.logStorageStatus, "loading");
  } finally {
    removeSession(profile.sessionId);
  }
});

function snapshot(sessions: DeviceSession[]): AppSnapshot {
  return {
    sessions,
    activeSessionId: sessions[0]?.profile.sessionId ?? null,
    devices: [],
    connectionKind: "bluetooth",
    connectionState: sessions.length > 0 ? "connected" : "disconnected",
    connectionError: "",
    sessionNotice: "",
  };
}

test("recoverable malformed telemetry keeps the connected session and adapts its message", () => {
  const current = snapshot([connectedSession("ble:one")]);
  const next = reduceTransportErrorState(current, {
    type: "error",
    sessionId: "ble:one",
    message: "invalid-payload",
  });

  assert.equal(next.sessions.length, 1);
  assert.equal(next.sessions[0]?.connectionState, "connected");
  assert.equal(next.connectionState, "connected");
  assert.equal(next.connectionError, "设备数据格式无效，已忽略本次数据。");
  assert.equal(next.sessionNotice, "设备数据格式无效，已忽略本次数据。");
});

test("remote session close reasons remain readable without transport text", () => {
  assert.equal(sessionDisconnectNotice("shutdown"), "设备已关机。");
  assert.equal(sessionDisconnectNotice("wifiDisabled"), "设备 Wi-Fi 已关闭。");
  assert.equal(sessionDisconnectNotice("linkLost"), "设备连接已中断，请重新连接。");
  assert.equal(sessionDisconnectNotice("unexpected"), "设备已断开。");
});

test("fatal link errors remove stale active sessions instead of rendering them as current", () => {
  const current = snapshot([connectedSession("ble:one")]);
  const next = reduceTransportErrorState(current, {
    type: "error",
    sessionId: "ble:one",
    message: "link lost",
    fatal: true,
  });

  assert.deepEqual(next.sessions, []);
  assert.equal(next.activeSessionId, null);
  assert.equal(next.connectionState, "failed");
});

test("a fatal error on one device remains visible while another device stays online", () => {
  const current = snapshot([connectedSession("ble:one"), connectedSession("ble:two")]);
  const next = reduceTransportErrorState(current, {
    type: "error",
    sessionId: "ble:one",
    message: "link lost",
    fatal: true,
  });

  assert.deepEqual(next.sessions.map((session) => session.profile.sessionId), ["ble:two"]);
  assert.equal(next.connectionState, "connected");
  assert.equal(next.sessionNotice, "设备连接已中断，请重新连接。");
});


test("device reset clears current CPR alarm count without erasing received history", () => {
  for (const prefix of ["ble", "wifi"]) {
    const sessionId = `${prefix}:one`;
    const session = connectedSession(sessionId);
    session.liveLogs = [{
      id: "press-fault", date: "2026-10-16", time: "12:00:00", level: "ERROR",
      module: "按压控制", event: "按压异常", summary: "按压异常", integrity: "需复核",
      source: "realtime", alarmLifecycle: AlarmLifecycle.Transient,
      deviceEvent: { code: 0x0110, arg0: 0, arg1: 0 },
    }];
    session.status = {
      sessionId, state: "fault", faultCode: 0x0110, mode: "unknown",
      runtimeSeconds: 0, batteryPercent: null, chargeState: "notCharging",
    };
    assert.equal(getAlarmCount(session), 1);
    const reset = reduceSessionStatus(session, { ...session.status, state: "idle", faultCode: 0 }, 1000);
    assert.equal(getAlarmCount(reset), 0);
    assert.deepEqual(reset.liveLogs, session.liveLogs);
  }
});
