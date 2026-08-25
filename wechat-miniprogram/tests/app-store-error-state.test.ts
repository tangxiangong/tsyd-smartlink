import assert from "node:assert/strict";
import test from "node:test";
import { reduceTransportErrorState, sessionDisconnectNotice } from "../miniprogram/state/app-store";
import type { AppSnapshot, DeviceSession } from "../miniprogram/services/types";

function connectedSession(sessionId: string): DeviceSession {
  return {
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
