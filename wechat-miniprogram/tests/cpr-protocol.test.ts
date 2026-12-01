import assert from "node:assert/strict";
import test from "node:test";
import {
  CprFrameStreamDecoder,
  CprProtocolError,
  FrameType,
  createCprFrame,
  decodeCprFrame,
  decodeHelloAckPayload,
  decodeSetupAuthChallenge,
  decodeLogDayPayload,
  decodeLogEventPayload,
  logEventLabel,
  decodeLogModuleUsagePayload,
  decodeLogStoragePayload,
  decodeSessionClosing,
  decodeStatusPayload,
  decodeBatteryPayload,
  decodeUsageTimePage,
  combineUsageTimePages,
  decodeStoredLogPayload,
  decodeStreamSamplePayload,
  decodeTargetsPayload,
  decodeWifiAuthResult,
  decodeWifiProvisionResult,
  encodeCprFrame,
  createWifiProvisionAck,
} from "../miniprogram/protocol/cpr-protocol";
import { createCprCurrentAlarm } from "../miniprogram/services/cpr-alarm";
import { AlarmLifecycle } from "../miniprogram/services/types";

test("Hello frame matches current desktop wire header", () => {
  const encoded = encodeCprFrame(createCprFrame(FrameType.Hello, 7));
  assert.deepEqual(
    [...encoded.slice(0, 10)],
    [0xaa, 0x56, 0x01, 0x00, 0x01, 0x00, 0x01, 0x07, 0, 0],
  );
  assert.equal(decodeCprFrame(encoded).frameType, FrameType.Hello);
});

test("auth request round-trips six digit PIN", () => {
  const pin = new TextEncoder().encode("123456");
  const decoded = decodeCprFrame(encodeCprFrame(createCprFrame(FrameType.AuthRequest, 8, pin)));
  assert.deepEqual([...decoded.payload], [...pin]);
});

test("profile 0x0002 transports a complete 32-byte realtime page", () => {
  const payload = new Uint8Array(32).fill(0x5a);
  const encoded = encodeCprFrame(createCprFrame(FrameType.StreamSample, 9, payload, 2));
  const decoded = decodeCprFrame(encoded);

  assert.equal(decoded.profileId, 2);
  assert.equal(decoded.payload.length, 32);
  assert.deepEqual([...decoded.payload], [...payload]);
});

test("SoftAP onboarding frame numbers and payloads match desktop", () => {
  assert.deepEqual(
    [
      FrameType.SetupAuthBegin,
      FrameType.SetupAuthChallenge,
      FrameType.SetupAuthProof,
      FrameType.SetupAuthResult,
      FrameType.WifiProvisionAck,
      FrameType.WifiOnboardingCancel,
    ],
    [0x11, 0x12, 0x13, 0x14, 0x15, 0x16],
  );
  const challenge = decodeSetupAuthChallenge([
    0x78, 0x56, 0x34, 0x12,
    ...Array.from({ length: 16 }, (_, index) => index),
    0x10, 0x20, 0x30, 0x40, 0x50, 0x60,
  ]);
  assert.equal(challenge.sessionId, 0x12345678);
  assert.deepEqual([...challenge.staMac], [0x10, 0x20, 0x30, 0x40, 0x50, 0x60]);
  assert.deepEqual([...createWifiProvisionAck(0x42, 0x12345678).payload], [0x78, 0x56, 0x34, 0x12]);
  assert.deepEqual(decodeWifiProvisionResult([0, 0, 0, 192, 168, 1, 42, 160, 70]), {
    host: "192.168.1.42",
    port: 18_080,
  });
});

test("status decoder preserves unknown battery and charging state", () => {
  const status = decodeStatusPayload([1, 4, 42, 0, 0, 0, 0xff, 0, 0, 1], "session");
  assert.equal(status.state, "running");
  assert.equal(status.mode, "30:2");
  assert.equal(status.runtimeSeconds, 42);
  assert.equal(status.batteryPercent, null);
  assert.equal(status.faultCode, 0);
  assert.equal(status.chargeState, "charging");
});

test("battery decoder reads health, cycles, and capacities on demand", () => {
  assert.deepEqual(decodeBatteryPayload([93, 127, 0, 0xd8, 0x0e, 0x88, 0x13]), {
    stateOfHealthPercent: 93,
    cycleCount: 127,
    remainingCapacityMah: 3_800,
    fullChargeCapacityMah: 5_000,
  });
});

test("battery decoder preserves unavailable gauge fields as null", () => {
  assert.deepEqual(decodeBatteryPayload([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), {
    stateOfHealthPercent: null,
    cycleCount: null,
    remainingCapacityMah: null,
    fullChargeCapacityMah: null,
  });
});

test("status decoder accepts only firmware-supported facade fault codes", () => {
  for (const fault of [0x0000, 0x0101, 0x0601, 0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503]) {
    const state = fault === 0 ? 1 : 3;
    const mode = fault === 0 ? 4 : 0;
    assert.equal(
      decodeStatusPayload([state, mode, 42, 0, 0, 0, 82, fault & 0xff, fault >> 8, 0], "session").faultCode,
      fault,
    );
  }
  assert.throws(
    () => decodeStatusPayload([1, 4, 42, 0, 0, 0, 82, 1, 1, 0], "session"),
    (error) => error instanceof CprProtocolError && error.code === "invalid-payload",
  );
  assert.throws(
    () => decodeStatusPayload([3, 4, 42, 0, 0, 0, 82, 0, 0, 0], "session"),
    (error) => error instanceof CprProtocolError && error.code === "invalid-payload",
  );
  assert.throws(
    () => decodeStatusPayload([1, 4, 42, 0, 0, 0, 82, 0x34, 0x12, 0], "session"),
    (error) => error instanceof CprProtocolError && error.code === "invalid-payload",
  );
  assert.throws(
    () => decodeStatusPayload([1, 4, 42, 0, 0, 0, 82, 0, 0, 3], "session"),
    (error) => error instanceof CprProtocolError && error.code === "invalid-payload",
  );
});

test("stream sample validity flags keep missing readings null", () => {
  const sample = decodeStreamSamplePayload(
    [0x31, 0x01, 0x38, 0x04, 0xf4, 0x01, 123, 0, 18, 0, 98, 0x4b, 0, 0x7b],
    "session",
  );
  assert.equal(sample.depthMm, 30.5);
  assert.equal(sample.rateBpm, 108);
  assert.equal(sample.tidalVolumeMl, null);
  assert.equal(sample.etco2Mmhg, 12.3);
  assert.equal(sample.respirationRateBpm, 18);
  assert.equal(sample.spo2Percent, 98);
  assert.equal(sample.pulseRateBpm, 75);
});

test("session closing reason is strict and readable", () => {
  assert.deepEqual(decodeSessionClosing([0x01]), {
    reason: "shutdown",
    message: "设备已关机",
  });
  assert.throws(() => decodeSessionClosing([0x05]), CprProtocolError);
});

test("HelloAck accepts factory numbers longer than sixteen bytes", () => {
  // TS-1001AH 前缀 9 字符，完整编号 17 字符，超过旧的 16 字节上限。
  const info = decodeHelloAckPayload([
    1, 2, 3, 9, 8, 0x54, 0x53, 0x2d, 0x31, 0x30, 0x30, 0x31, 0x41, 0x48, 0x32,
    0x30, 0x32, 0x36, 0x30, 0x30, 0x30, 0x31,
  ]);
  assert.equal(info.productNumber, "TS-1001AH20260001");

  // 型号字段的上限为 16 字节。
  assert.throws(() =>
    decodeHelloAckPayload([1, 2, 3, 17, 0, ...new Array(17).fill(0x41)]),
  );
});

test("HelloAck, targets and logs decode like desktop", () => {
  const info = decodeHelloAckPayload([
    1, 2, 3, 8, 8, 0x54, 0x53, 0x2d, 0x33, 0x30, 0x30, 0x33, 0x45, 0x30, 0x31,
    0x32, 0x33, 0x34, 0x35, 0x36, 0x37,
  ]);
  assert.deepEqual(info, {
    profileId: 1,
    protocolVersion: "1.0",
    firmware: "1.2.3",
    model: "TS-3003E",
    productNumber: "TS-3003E01234567",
  });
  assert.deepEqual(decodeTargetsPayload([0x90, 0x01, 0x4c, 0x04, 0xf4, 0x01], "session"), {
    sessionId: "session",
    targetDepthMm: 40,
    targetRateBpm: 110,
    targetTidalVolumeMl: 500,
  });
  const event = decodeLogEventPayload([2, 5, 1, 5, 0x34, 0x12, 0x78, 0x56], "session");
  assert.equal(event.module, "无线通信");
  assert.equal(event.eventName, "无线链路状态");
  assert.equal(event.summary, "无线外设已连接");
  assert.equal(event.alarmLifecycle, AlarmLifecycle.Transient);
  const wirelessFault = decodeLogEventPayload(
    [2, 5, 2, 5, 0x07, 0x03, 0x0a, 0x01],
    "session",
  );
  assert.equal(wirelessFault.eventName, "无线模组故障");
  assert.equal(
    wirelessFault.summary,
    "Wi-Fi、桌面蓝牙、PO50B连续 3 次启动失败，设备已断电并停止自动重试",
  );
});

test("STATUS faults create explicit active alarms", () => {
  assert.deepEqual(createCprCurrentAlarm(0x0101, "12:00:00", new Date("2026-09-02T04:00:00Z")), {
    id: "cpr-current-alarm-257",
    date: "2026/9/2",
    time: "12:00:00",
    level: "ERROR",
    module: "心肺复苏机",
    event: "按压硬件故障",
    summary: "按压硬件故障",
    integrity: "需复核",
    source: "realtime",
    alarmLifecycle: AlarmLifecycle.Active,
    deviceEvent: { code: 0x0101, arg0: 0, arg1: 0 },
  });
  assert.equal(createCprCurrentAlarm(0, "12:00:00"), null);
});

test("history payloads decode current desktop layout", () => {
  const dayPayload = [3, 0, 1, 0, 0, 0, 0, 42, 0, 0, 0];
  const date = 20260707;
  dayPayload.splice(3, 4, date & 0xff, (date >>> 8) & 0xff, (date >>> 16) & 0xff, (date >>> 24) & 0xff);
  assert.deepEqual(decodeLogDayPayload(dayPayload), {
    totalDays: 3,
    valid: true,
    dateYyyymmdd: date,
    recordCount: 42,
  });
  const stored = decodeStoredLogPayload(
    [0x80, 0x4f, 0x78, 0x6a, 0, 6, 0x02, 0x06, ...Array(23).fill(0)],
    date,
    0,
  );
  assert.equal(stored.level, "INFO");
  assert.equal(stored.code, 0x0602);

  const fanState = decodeStoredLogPayload(
    [0x81, 0x4f, 0x78, 0x6a, 0, 6, 0x0a, 0x06, 0, 0, 4, 0x05, 0x04, 0xa4, 0x01, ...Array(16).fill(0)],
    date,
    1,
  );
  assert.equal(fanState.eventName, "外设状态");
  assert.equal(fanState.summary, "通气风扇已开启");
});

test("stored ventilation preserves the outcome and measured interval", () => {
  const record = wirelessHistory(0x0203, [244, 1, 200, 0, 0, 0, 0, 0, 232, 3]);
  for (const [flags, outcome] of [[0, "通气完成"], [4, "通气中止"]] as const) {
    record[8] = flags;
    assert.equal(decodeStoredLogPayload(record, 20261201, 0).summary,
      `${outcome}，设定潮气量 500 mL，估算输出 200 mL，耗时 1000 ms`);
  }
});

test("homing diagnostics reject contradictory success and fault fields", () => {
  const record = wirelessHistory(0x0109, [1, 0, 0, 0, 0, 0, 42, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  record[8] = 8;
  assert.match(decodeStoredLogPayload(record, 20261201, 0).summary, /开机归位：完成，耗时 42 ms/);
  record[15] = 9;
  assert.throws(() => decodeStoredLogPayload(record, 20261201, 0));
});

test("stored motor warnings retain the reported timeout or invalid frame length", () => {
  for (const [data, summary] of [
    [[3, 0, 0, 0, 0, 0, 100, 0], "发出指令后 100 ms 内未收到电机应答"],
    [[3, 0, 0, 0, 7, 0, 0, 0], "电机回包无法解析，收到 7 字节"],
  ] as const) {
    const record = wirelessHistory(0x010a, [...data]);
    record[4] = 1;
    const log = decodeStoredLogPayload(record, 20261201, 0);
    assert.equal(log.eventName, "电机通信");
    assert.equal(log.summary, summary);
  }
});

test("log storage fault keeps a readable reason", () => {
  const event = decodeLogEventPayload([2, 6, 7, 6, 2, 1, 0xac, 0xff], "session");
  assert.equal(event.eventName, "日志存储故障");
  assert.equal(event.summary, "日志文件系统元数据损坏，已停止持久化并保留现场数据");
});

test("optical start rejection and CO2 silence keep readable reasons", () => {
  const optical = decodeLogEventPayload([2, 1, 1, 1, 0xff, 0x02, 0x1e, 0], "session");
  assert.equal(optical.summary, "启动被拒绝：光耦传感器离线，电机未启动");

  const co2 = decodeLogEventPayload([1, 4, 3, 4, 0, 1, 8, 0], "session");
  assert.equal(co2.summary, "二氧化碳传感器已离线：连续 3 秒未收到完整有效数据");
});

test("carbon dioxide log labels use chemical notation", () => {
  const co2 = decodeLogEventPayload([1, 4, 1, 4, 0, 0, 0, 0], "session");
  assert.equal(co2.module, "EtCO₂ 监测");
  assert.equal(co2.eventName, "CO₂ 硬件故障");
});

test("stream decoder reassembles split CPR frame", () => {
  const encoded = encodeCprFrame(createCprFrame(FrameType.Status, 7, new Uint8Array(9)));
  const decoder = new CprFrameStreamDecoder();
  assert.deepEqual(decoder.push(encoded.slice(0, 5)), []);
  const decoded = decoder.push(encoded.slice(5));
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0] instanceof Error, false);
});

test("WiFi auth results map the device codes to WiFi-specific messages", () => {
  assert.equal(decodeWifiAuthResult([0]), undefined);
  assert.throws(() => decodeWifiAuthResult([1]), /Wi-Fi 配对码错误/);
  assert.throws(() => decodeWifiAuthResult([2]), /30 秒/);
  assert.throws(() => decodeWifiAuthResult([3]), /Wi-Fi 配对认证/);
  assert.throws(() => decodeWifiAuthResult([4]), /无效/);
  assert.throws(() => decodeWifiAuthResult([]), CprProtocolError);
});

test("log storage payloads decode the desktop golden vectors", () => {
  const storage = [0x03, 0, 0, 0, 1, 0xd2, 0x04, 0, 0, 0x38, 0, 7, 0];
  assert.deepEqual(decodeLogStoragePayload(storage), {
    online: true,
    mounted: true,
    hadWriteError: false,
    capacityBytes: 16 * 1024 * 1024,
    totalRecords: 1234,
    recordSlotSize: 56,
    totalDays: 7,
  });
  assert.throws(() => decodeLogStoragePayload(storage.slice(0, 12)), CprProtocolError);
  assert.throws(() => decodeLogStoragePayload([...storage, 0]), CprProtocolError);

  const usage: number[] = [];
  for (const records of [700, 0, 34, 0, 0, 500, 0]) {
    usage.push(
      records & 0xff,
      (records >>> 8) & 0xff,
      (records >>> 16) & 0xff,
      (records >>> 24) & 0xff,
    );
  }
  assert.deepEqual(decodeLogModuleUsagePayload(usage), [700, 0, 34, 0, 0, 500, 0]);
  assert.throws(() => decodeLogModuleUsagePayload(usage.slice(0, 24)), CprProtocolError);
  assert.deepEqual(decodeLogModuleUsagePayload(usage.slice(0, 8), 2), [700, 0]);
  assert.throws(() => decodeLogModuleUsagePayload(usage, 2), CprProtocolError);

  // 两个应答分成两帧，正是因为通用帧只有 32 字节 Payload。
  assert.ok(storage.length + usage.length > 32);
  assert.equal(FrameType.LogStorage, 0x37);
  assert.equal(FrameType.LogModuleUsage, 0x39);
});


test("unnumbered HelloAck retains the exact model for every pump variant", () => {
  for (const model of ["TS-1003A", "TS-1003B", "TS-1003AH", "TS-1003BH"]) {
    const payload = [1, 0, 0, model.length, 0, ...Array.from(model, (char) => char.charCodeAt(0))];
    const info = decodeHelloAckPayload(payload, 2);
    assert.equal(info.model, model);
    assert.equal(info.productNumber, null);
    assert.throws(() => decodeHelloAckPayload(payload.slice(0, -1), 2));
  }
  assert.throws(() => decodeHelloAckPayload([1, 0, 0, 0], 2));
  assert.throws(() => decodeHelloAckPayload([1, 0, 0, 1, 1, 65, 49], 2));
});


test("MCC alarm catalog uses existing status and eight-byte log payloads", () => {
  const warnings = new Set([0x010d, 0x010e, 0x0304, 0x0404, 0x0503]);
  for (const code of [0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503]) {
    const status = decodeStatusPayload([3, 0, 0, 0, 0, 0, 82, code & 255, code >> 8, 0], "session");
    const level = warnings.has(code) ? "WARN" : "ERROR";
    const current = createCprCurrentAlarm(status.faultCode, "12:00:00");
    const log = decodeLogEventPayload([level === "WARN" ? 1 : 2, code >> 8, code & 255, code >> 8, code >= 0x010c && code <= 0x010e ? code - 0x010b : 0, 0, 0, 0], "session");
    assert.equal(current?.level, level);
    assert.equal(log.eventName, current?.event);
    if (code >= 0x010c && code <= 0x010e) assert.ok(log.summary.includes("触发诊断未保留"));
    else assert.equal(log.summary, current?.event);
    assert.equal(log.alarmLifecycle, AlarmLifecycle.Transient);
  }
  assert.equal(createCprCurrentAlarm(decodeStatusPayload([0,0,0,0,0,0,82,0,0,0], "session").faultCode, "12:00:01"), null);
});

test("MCC history rejects missing typed details", () => {
  for (const [code, length] of [
    [0x0105,12], [0x0103,8], [0x0203,10], [0x0301,8],
    [0x0303,8], [0x0501,10], [0x0606,8], [0x060a,4],
    [0x0703,6], [0x0704,1], [0x0705,1], [0x0609,1],
  ]) {
    for (let len = 0; len < length; len++) {
      const p = new Uint8Array(31);
      p.set([code >> 8, code & 255, code >> 8, 0, 0, len], 5);
      assert.throws(() => decodeStoredLogPayload(p,20260914,0), code.toString(16) + " len=" + len);
    }
  }
  const start = new Uint8Array(31);
  start.set([1,5,1,0,0,12],5);
  assert.throws(() => decodeStoredLogPayload(start,20260914,0));
});

test("MCC history uses complete snapshots and rejects the retired layout", () => {
  const p = new Uint8Array(31);
  p.set([0,0,0,0,0,1,5,1,0,128,12,4,35,110,0,244,1,83,1,0,0,0,0]);
  assert.equal(decodeStoredLogPayload(p,20260914,0).summary,"按压启动 连续按压 110 3.5 500");
  p[6]=7;
  assert.equal(decodeStoredLogPayload(p,20260914,1).summary,"按压停止 连续按压 110 3.5 500 00:05:39");
  p[6]=1; p[21]=12;
  assert.equal(decodeStoredLogPayload(p,20260914,2).summary,"电机失联 00:05:39");
  p[10]=11;
  assert.throws(() => decodeStoredLogPayload(p,20260914,3));
  assert.throws(() => decodeStoredLogPayload(p.slice(0,12),20260914,3));
});


// Golden bytes are also asserted against the C firmware encoder.
const usageGolden = [
  [0,1,1,42,32,78,0,0,1,0,0,0,1,0,0,0,1,0,0,0,2,0,0,0,3,0,0,0],
  [1,1,1,42,32,78,0,0,1,0,0,0,1,0,0,0,4,0,0,0,5,0,0,0,6,0,0,0],
  [2,1,1,42,32,78,0,0,1,0,0,0,1,0,0,0,7,0,0,0,0,0,0,0,0,0,0,0],
];

test("usage pages preserve 64-bit lifetime totals and all seven device days", () => {
  assert.equal(FrameType.GetUsageTime, 0x24);
  assert.equal(FrameType.UsageTime, 0x25);
  assert.deepEqual(combineUsageTimePages(decodeUsageTimePage(usageGolden[0],0), decodeUsageTimePage(usageGolden[1],1), decodeUsageTimePage(usageGolden[2],2)), {
    firstDay: 20000, status: "ready", totalSeconds: 4294967297, daySeconds: [1,2,3,4,5,6,7],
  });
});

test("usage pages reject mixed snapshots, truncation, padding and unsafe totals", () => {
  const first = decodeUsageTimePage(usageGolden[0],0);
  const second = decodeUsageTimePage(usageGolden[1],1);
  const third = decodeUsageTimePage(usageGolden[2],2);
  assert.throws(() => combineUsageTimePages(first,{...second,token:43},third));
  assert.throws(() => combineUsageTimePages(first,{...second,total:42},third));
  assert.throws(() => decodeUsageTimePage(usageGolden[0].slice(1),0));
  assert.throws(() => decodeUsageTimePage(usageGolden[0],1));
  const padded = [...usageGolden[2]]; padded[20] = 1;
  assert.throws(() => decodeUsageTimePage(padded,2));
  const unsafe = [...usageGolden[0]]; unsafe[15] = 255;
  assert.throws(() => decodeUsageTimePage(unsafe,0));
});

test("unknown usage stays null and save failures keep recovered totals", () => {
  const unknown = usageGolden.map((page,i) => {
    const bytes = new Uint8Array(28); bytes.set(page.slice(0,8));
    bytes[0]=i; bytes[1]=2; bytes[2]=0;
    return decodeUsageTimePage(bytes,i);
  });
  assert.deepEqual(combineUsageTimePages(unknown[0],unknown[1],unknown[2]), {
    firstDay:20000,status:"storageError",totalSeconds:null,daySeconds:Array(7).fill(null),
  });
  const known = usageGolden.map((page,i) => { const bytes=[...page];bytes[1]=2;return decodeUsageTimePage(bytes,i); });
  assert.equal(combineUsageTimePages(known[0],known[1],known[2]).totalSeconds,4294967297);
});

test("new MCC alarms decode and retain product warning severity", () => {
  for (const code of [0x0110,0x0306,0x0405,0x0605]) {
    assert.equal(decodeStatusPayload([3,0,0,0,0,0,80,code&255,code>>8,0],"session").faultCode,code);
    assert.equal(createCprCurrentAlarm(code,"12:00")?.level,code===0x0306?"WARN":"ERROR");
    assert.notEqual(createCprCurrentAlarm(code,"12:00")?.event,"设备状态数据异常");
    assert.equal(decodeLogEventPayload([code===0x0306?1:2,code>>8,code&255,code>>8,0,0,0,0],"session").code,code);
  }
});

test("CPR live logs use firmware alarm levels while stored logs retain all levels", () => {
  assert.equal(decodeLogEventPayload([1, 3, 4, 3, 0, 0, 0, 0], "session").level, "WARN");
  assert.equal(decodeLogEventPayload([2, 1, 15, 1, 0, 0, 0, 0], "session").level, "ERROR");
  for (const level of [0, 3, 4, 255]) {
    assert.throws(() => decodeLogEventPayload([level, 1, 15, 1, 0, 0, 0, 0], "session"));
  }
  for (const [level, name] of ["INFO", "WARN", "ERROR", "DEBUG"].entries()) {
    const record = wirelessHistory(0x0602, []);
    record[4] = level;
    assert.equal(decodeStoredLogPayload(record, 20261016, 0).level, name);
  }
});

test("CPR realtime alarm episodes use their concrete desktop alarm titles", () => {
  assert.equal(logEventLabel(0x060b), "报警发生");
  assert.equal(logEventLabel(0x0603), "系统硬件故障");
  for (const [id, title] of [[9, "按压异常"], [11, "电池通信异常"], [12, "系统错误：主从 SPI 通信异常"]] as const) {
    const event = decodeLogEventPayload([2, 6, 11, 6, id, 0, 0, 0], "session");
    assert.equal(event.eventName, title);
    assert.equal(event.summary, title);
  }
});

test("CPR realtime system faults preserve desktop reset and self-check details", () => {
  const cases = [
    [0xe102, 0, "处理器硬故障", "处理器发生硬故障并复位"],
    [0xe204, 3, "任务看门狗超时", "系统因任务看门狗超时复位，超时任务：按压控制、光耦采集"],
    [0xe204, 0, "任务看门狗超时", "系统因任务看门狗超时复位，未记录超时任务"],
    [0, 5, "从控板通信自检故障", "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接"],
    [0, 0, "系统硬件故障", "系统硬件故障，记录未包含具体外设归因"],
  ] as const;
  for (const [arg0, arg1, title, summary] of cases) {
    const event = decodeLogEventPayload([2, 6, 3, 6, arg0 & 255, arg0 >> 8, arg1 & 255, arg1 >> 8], "session");
    assert.equal(event.eventName, title);
    assert.equal(event.summary, summary);
  }
});

function wirelessHistory(code: number, data: number[]) {
  const bytes=new Uint8Array(31);bytes[4]=1;bytes[5]=code>>8;bytes[6]=code&255;bytes[7]=code>>8;
  bytes[10]=data.length;bytes.set(data,11);return bytes;
}

test("new alarm episodes and handle recovery records remain readable in history", () => {
  for (let id=4;id<=12;id++) {
    const record=decodeStoredLogPayload(wirelessHistory(0x060b,[id]),20261016,0);
    assert.ok(record.summary.length>0);
    assert.notEqual(record.summary,"报警发生");
  }
  for (const [code,data] of [[0x0708,[1,1]],[0x0709,[]],[0x070a,[]]] as const) {
    assert.match(decodeStoredLogPayload(wirelessHistory(code,[...data]),20261016,0).summary,/手柄/);
  }
  for (const data of [[],[0],[13],[1],[2],[3],[1,2]]) assert.throws(()=>decodeStoredLogPayload(wirelessHistory(0x060b,data),20261016,0));
});

test("CO2 history distinguishes connected, disconnected, unconfirmed and faults", () => {
  const summary=(data:number[])=>decodeStoredLogPayload(wirelessHistory(0x0403,data),20261016,0).summary;
  assert.match(summary([1,1,0,0]),/已连接/);
  assert.match(summary([0,1,0,0]),/已离线/);
  assert.match(summary([0,0,0,0]),/尚未确认/);
  assert.doesNotMatch(summary([0,0,1,0]),/尚未确认/);
  assert.throws(()=>summary([2,1,0,0]));
});


test("airway fault history accepts the complete firmware snapshot", () => {
  const data = Array(20).fill(0); data[0] = 6; data[1] = 10; data[19] = 0x7f;
  const bytes = wirelessHistory(0x060a, data);
  const encoded = encodeCprFrame(createCprFrame(FrameType.StoredLog, 9, bytes));
  assert.equal(encoded.length, 43);
  const decoder = new CprFrameStreamDecoder();
  assert.deepEqual(decoder.push(encoded.slice(0, 31)), []);
  assert.deepEqual(decoder.push(encoded.slice(31)), [decodeCprFrame(encoded)]);
  assert.match(decodeStoredLogPayload(bytes, 20261016, 0).summary, /气道阀故障/);
  bytes[11] = 1;
  assert.throws(() => decodeStoredLogPayload(bytes, 20261016, 0));
});

test("optical alarm trigger data stays identical in live and history payloads", () => {
  const cases: [number[], string][] = [[[1, 2, 20, 24, 3, 3, 20, 24, 1, 1, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0], "偏差4 mm"], [[2, 1, 81, 0, 2, 3, 20, 20, 1, 1, 20, 0, 0, 0, 0, 0, 0, 1, 20, 0], "A路通信离线"], [[3, 1, 82, 0, 1, 3, 20, 20, 1, 1, 0, 0, 20, 0, 0, 0, 0, 2, 20, 0], "B路通信离线"], [[1, 3, 21, 0, 3, 3, 60, 20, 4, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "A路位型错误"], [[1, 3, 22, 0, 3, 3, 20, 60, 1, 4, 0, 0, 0, 0, 0, 5, 0, 2, 5, 0], "B路位型错误"], [[1, 4, 21, 0, 3, 3, 73, 20, 1, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "深度超出0～72 mm"], [[1, 5, 21, 0, 3, 3, 30, 20, 8, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "未知或组合采样状态"], [[1, 6, 43, 0, 3, 3, 20, 20, 2, 2, 0, 0, 0, 0, 0, 0, 10, 3, 10, 0], "无有效遮挡"], [[1, 7, 23, 0, 3, 3, 60, 73, 4, 1, 0, 0, 0, 0, 5, 5, 0, 3, 5, 0], "多种采样异常"], [[1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 3, 20, 0], "通信离线"], [[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "触发诊断未保留"]];
  for (const [p, expected] of cases) {
    const stored = decodeStoredLogPayload(wirelessHistory(0x060b,p),20261028,0);
    const live = decodeLogEventPayload([1,6,11,6,...p.slice(0,4)],"session");
    assert.ok(stored.summary.includes(expected), stored.summary);
    assert.ok(live.summary.includes(expected), live.summary);
    const canonical = decodeLogEventPayload([1,1,11+p[0],1,...p.slice(0,4)],"session");
    assert.ok(canonical.summary.includes(expected), canonical.summary);
    assert.equal(stored.arg0, live.arg0); assert.equal(stored.arg1, live.arg1);
  }
  const original = cases[0][0];
  for (const [offset,value] of [[1,8],[4,4],[8,2],[17,1],[18,3],[6,73]]) {
    const bad = [...original]; bad[offset] = value;
    assert.throws(() => decodeStoredLogPayload(wirelessHistory(0x060b,bad),20261028,0));
  }
  assert.throws(() => decodeStoredLogPayload(wirelessHistory(0x060b,original.slice(0,19)),20261028,0));
  assert.throws(() => decodeLogEventPayload([1,6,11,6,1,2,20,21],"session"));
  assert.throws(() => decodeLogEventPayload([1,6,11,6,2,3,21,0],"session"));
});
