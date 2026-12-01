import { describe, expect, test } from "bun:test";
import {
  appendInfusionTextChunk,
  decodeInfusionFrame,
  decodeInfusionLogFrame,
  infusionAlarmLevel,
  infusionAlarmName,
  infusionStoredEventName,
  INFUSION_PROFILE_ID,
  SUPPORTED_INFUSION_STORED_LOG_CODES,
} from "../src/lib/infusion-protocol";
import { AlarmLifecycle } from "../src/lib/types";

function frame(opcode: number, payload: number[]) {
  return { sessionId: "ble:pump", profileId: INFUSION_PROFILE_ID, opcode, seq: 1, payload };
}

describe("infusion profile 0x0002", () => {
  test("decodes voltage status without CPR mode mapping", () => {
    const patch = decodeInfusionFrame(frame(0x04, [1, 4, 42, 0, 0, 0, 0xe0, 0x2e, 0, 0, 1]));
    expect(patch).toEqual({
      runState: "running",
      mode: "program",
      runtimeSeconds: 42,
      batteryPercent: 80,
      faultCode: 0,
      chargeState: "charging",
    });
  });

  test("decodes the 32 byte live sample page including current alarm state", () => {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, 7 | (20 << 3), 1, 0, 20, 0]);
    new DataView(payload.buffer).setUint32(8, 6025, true);
    new DataView(payload.buffer).setUint32(12, 5000, true);
    new DataView(payload.buffer).setUint32(16, 368, true);
    new DataView(payload.buffer).setUint32(20, 27_738, true);
    new DataView(payload.buffer).setUint16(24, 120, true);
    new DataView(payload.buffer).setUint16(26, 500, true);
    new DataView(payload.buffer).setUint16(28, 370, true);
    new DataView(payload.buffer).setUint16(30, 368, true);
    expect(decodeInfusionFrame(frame(0x20, [...payload]))).toMatchObject({
      generation: 7,
      runState: "idle",
      mode: "volume",
      specialState: null,
      faultCode: 20,
      flowRateMlPerHour: 60.25,
      presetVolumeMl: 500,
      accumulatedVolumeMl: 36.8,
      pressureKpa: 12,
      pressureScaleMaxKpa: 50,
      heaterSetTemperatureC: 37,
      heaterCurrentTemperatureC: 36.8,
    });
  });

  test("decodes the existing firmware's 37 °C setting and disconnected sensor vector", () => {
    const payload = [
      1, 0, 7, 7, 1, 0, 20, 0,
      0x89, 0x17, 0, 0, 0x88, 0x13, 0, 0,
      0x70, 1, 0, 0, 0x5a, 0x6c, 0, 0,
      0x78, 0, 0xf4, 1, 0x74, 0x0e, 0xd4, 0xfe,
    ];
    expect(decodeInfusionFrame(frame(0x20, payload))).toMatchObject({
      heaterSetTemperatureC: 37,
      heaterCurrentTemperatureC: null,
      flowRateMlPerHour: 60.25,
      pressureKpa: 12,
      remainingTimeSeconds: 27_738,
    });
  });

  test.each([
    [300, 30], [370, 37], [470, 47],
    [3000, 30], [3700, 37], [4700, 47],
    [0, null], [299, null], [471, null], [3001, null], [4701, null], [0xffff, null],
  ] as const)("validates heater setting raw %i as %s °C", (raw, expected) => {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, 2, 1, 0]);
    new DataView(payload.buffer).setUint16(28, raw, true);
    expect(decodeInfusionFrame(frame(0x20, [...payload]))).toMatchObject({
      heaterSetTemperatureC: expected,
      heaterCurrentTemperatureC: null,
    });
  });

  test.each([
    [0, 0], [368, 36.8], [999, 99.9], [0xff38, -20], [0xffff, -0.1],
    [0xfed4, null], [0xff37, null], [1000, null], [0x7fff, null], [0x8000, null],
  ] as const)("validates heater sensor raw %i as %s °C", (raw, expected) => {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, 4, 1, 0]);
    new DataView(payload.buffer).setUint16(30, raw, true);
    expect(decodeInfusionFrame(frame(0x20, [...payload]))).toMatchObject({
      heaterSetTemperatureC: null,
      heaterCurrentTemperatureC: expected,
    });
  });

  test.each([0, 2, 4, 6])("respects independent temperature validity flags %i", (flags) => {
    const payload = new Uint8Array(32);
    payload.set([1, 0, 7, flags, 1, 0]);
    const view = new DataView(payload.buffer);
    view.setUint16(28, 3700, true);
    view.setUint16(30, 368, true);
    expect(decodeInfusionFrame(frame(0x20, [...payload]))).toMatchObject({
      heaterSetTemperatureC: flags & 2 ? 37 : null,
      heaterCurrentTemperatureC: flags & 4 ? 36.8 : null,
    });
  });

  test("rejects malformed and foreign profile pages", () => {
    expect(decodeInfusionFrame({ ...frame(0x20, [1, 0]), profileId: 1 })).toBeNull();
    expect(decodeInfusionFrame(frame(0x20, [2, 0, 0, 0]))).toBeNull();
    expect(decodeInfusionFrame(frame(0x04, [3, 0, 0, 0, 0, 0, 0xe0, 0x2e, 20, 0, 0]))).toBeNull();
    expect(decodeInfusionFrame(frame(0x04, [0, 4, 0, 0, 0, 0, 0xe0, 0x2e, 20, 0, 0]))).toEqual({
      runState: "idle",
      mode: "program",
      runtimeSeconds: 0,
      batteryPercent: 80,
      faultCode: 20,
      chargeState: "notCharging",
    });
    expect(decodeInfusionFrame(frame(0x04, [3, 0, 0, 0, 0, 0, 0xe0, 0x2e, 0, 0, 0]))).toBeNull();
    const invalidAlarm = new Array(32).fill(0);
    invalidAlarm.splice(0, 6, 1, 0, 1, 21 << 3, 1, 0);
    expect(decodeInfusionFrame(frame(0x20, invalidAlarm))).toBeNull();
    const activeWithoutFaultState = new Array(32).fill(0);
    activeWithoutFaultState.splice(0, 6, 1, 0, 1, 20 << 3, 1, 0);
    expect(decodeInfusionFrame(frame(0x20, activeWithoutFaultState))).toMatchObject({
      runState: "idle",
      mode: "volume",
      faultCode: 20,
    });
    const faultStateWithoutActive = new Array(32).fill(0);
    faultStateWithoutActive.splice(0, 6, 1, 0, 1, 0, 1, 3 << 2);
    expect(decodeInfusionFrame(frame(0x20, faultStateWithoutActive))).toBeNull();
    const invalidProgram = new Array(28).fill(0);
    invalidProgram.splice(0, 4, 1, 1, 1, 0);
    invalidProgram[14] = 8;
    expect(decodeInfusionFrame(frame(0x20, invalidProgram))).toBeNull();
  });

  test("accepts only WARN/ERROR alarm events with readable names", () => {
    expect(decodeInfusionLogFrame(frame(0x30, [0, 1, 4, 1, 0, 0, 0, 0]))).toBeNull();
    expect(decodeInfusionLogFrame(frame(0x30, [3, 1, 1, 2, 0, 0, 0, 0]))).toBeNull();
    expect(decodeInfusionLogFrame(frame(0x30, [1, 1, 19, 2, 0, 0, 0, 0]))).toMatchObject({
      level: "WARN",
      eventName: "交流电源断开",
      summary: "交流供电已断开，设备检测到电源切换",
      alarmLifecycle: AlarmLifecycle.Transient,
    });
    expect(decodeInfusionLogFrame(frame(0x30, [2, 1, 1, 2, 0, 0, 0, 0]))).toMatchObject({
      level: "ERROR",
      eventName: "下气泡报警",
    });
    const sensorAlarms = [
      [9, "上气泡传感器故障"],
      [10, "上压力传感器故障"],
      [15, "下气泡传感器故障"],
      [16, "下压力传感器故障"],
    ] as const;
    sensorAlarms.forEach(([alarmId, eventName]) => {
      expect(infusionAlarmName(alarmId)).toBe(eventName);
      expect(infusionAlarmLevel(alarmId)).toBe("ERROR");
      expect(decodeInfusionLogFrame(frame(0x30, [2, 1, alarmId, 2, 0, 0, 0, 0]))).toMatchObject({
        level: "ERROR",
        eventName,
        code: 0x0200 + alarmId,
      });
    });
  });

  test("maps stored action and alarm codes without CPR semantics", () => {
    expect(infusionStoredEventName(0x0102)).toBe("关机");
    expect(SUPPORTED_INFUSION_STORED_LOG_CODES).toContain(0x0101);
    expect(infusionStoredEventName(0x0101)).toBe("开机");
    expect(infusionStoredEventName(0x010a)).toBe("停止 Bolus");
    expect(infusionStoredEventName(0x0210)).toBe("下压力传感器故障");
    expect(infusionStoredEventName(0x0214)).toBe("长时间未操作");
  });

  test("assembles UTF-8 text by byte offset before decoding", () => {
    const bytes = [0xe8, 0x8d, 0xaf, 0xe7, 0x89, 0xa9, 0x41]; // 药物A
    const first = appendInfusionTextChunk(undefined, {
      kind: "drug",
      total: bytes.length,
      offset: 0,
      bytes: bytes.slice(0, 4),
    });
    expect(first.complete).toBe(false);
    const second = appendInfusionTextChunk(first.assembly, {
      kind: "drug",
      total: bytes.length,
      offset: 4,
      bytes: bytes.slice(4),
    });
    expect(second).toMatchObject({ complete: true, text: "药物A" });
  });
});
