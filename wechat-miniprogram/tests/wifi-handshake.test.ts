// Bun runs these transport tests; runtime app types do not depend on Bun.
const { afterEach, beforeEach, expect, mock, test } = require("bun:test");
import assert from "node:assert/strict";
import { mock as nodeMock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createDeviceFrame, encodeDeviceFrame, readU32Le, u16Le, u32Le, type DeviceFrame } from "../miniprogram/protocol/device-protocol";
import { encodeWifiEnvelope, WifiEnvelopeParser } from "../miniprogram/protocol/wifi-envelope";
import { FrameType } from "../miniprogram/protocol/cpr-protocol";
import * as XLSX from "xlsx";
import fixtures from "../../tests/fixtures/wireless-history-export.json";
import { logExportDeviceKey } from "../miniprogram/services/log-export-progress";
import { TcpSocketBudget, tcpSocketBudget } from "../miniprogram/services/tcp-socket-budget";

/** Restores access to the application's socket budget after each simulated connection. */
const originalSocketCreate = tcpSocketBudget.create;

beforeEach(() => {
  // The rolling creation budget counts even closed sockets. Each fake device gets a fresh budget.
  const budget = new TcpSocketBudget();
  tcpSocketBudget.create = budget.create.bind(budget);
});

afterEach(() => {
  tcpSocketBudget.create = originalSocketCreate;
});

class FakeSocket {
  requests: DeviceFrame[] = [];
  closed = false;
  connected = 0;
  onRequest: (frame: DeviceFrame) => void = () => undefined;
  private connectedCallback = () => {};
  private messageCallback = (_data: { message: ArrayBuffer }) => {};
  private closeCallback = () => {};
  private errorCallbacks: Array<(error: { errMsg?: string }) => void> = [];
  private parser = new WifiEnvelopeParser();
  onConnect(callback: () => void) { this.connectedCallback = callback; }
  onMessage(callback: (data: { message: ArrayBuffer }) => void) { this.messageCallback = callback; }
  onError(callback: (error: { errMsg?: string }) => void) { this.errorCallbacks.push(callback); }
  fail() { this.errorCallbacks.forEach(callback => callback({ errMsg: "Broken pipe" })); }
  onClose(callback: () => void) { this.closeCallback = callback; }
  connect() { this.connected += 1; this.connectedCallback(); }
  close() { this.closed = true; this.closeCallback(); }
  write(data: ArrayBuffer) {
    for (const frame of this.parser.push(data)) {
      if (frame instanceof Error) throw frame;
      this.requests.push(frame);
      this.onRequest(frame);
    }
  }
  receive(data: Uint8Array) { this.messageCallback({ message: Uint8Array.from(data).buffer }); }
}
let socket: FakeSocket;
mock.module("@tarojs/taro", () => ({ default: { createTCPSocket: () => socket } }));
const { connectWifiDevice, createWifiHistoryExport, disconnectWifiDevice, getWifiUsageTime, startWifiStream } = await import("../miniprogram/transports/wifi-transport");

for (const profileId of [2, 3]) {
  test(`profile ${profileId} survives lost Hello and split reply before authentication`, async () => {
    socket = new FakeSocket();
    const model = profileId === 3 ? "TS-1002CH" : "TS-1003AH";
    let hellos = 0;
    let tail = new Uint8Array();
    socket.onRequest = (frame) => {
      expect(frame.profileId).toBe(profileId);
      if (frame.opcode === FrameType.Hello) {
        hellos += 1;
        expect(frame.seq).toBe(1);
        if (hellos === 1) return; // firmware has not registered SocketSeed
        if (hellos === 2) {
          const payload = [1, 0, 0, model.length, 0, ...Array.from(model, (ch) => ch.charCodeAt(0))];
          const reply = encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(profileId, FrameType.HelloAck, frame.seq, payload)));
          tail = reply.slice(8);
          socket.receive(reply.slice(0, 8));
        } else socket.receive(tail);
      } else if (frame.opcode === FrameType.AuthRequest) {
        expect(hellos).toBe(3);
        expect(frame.seq).toBe(2);
        socket.receive(encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(profileId, FrameType.AuthResult, frame.seq, [0]))));
      } else throw new Error(`Unexpected opcode ${frame.opcode}`);
    };
    try {
      const connected = await connectWifiDevice("192.0.2.1", 18080, "000000", profileId);
      expect(connected.profileId).toBe(profileId);
      expect(connected.advertisedName).toBe(model);
      expect(socket.connected).toBe(1);
      expect(socket.requests.map((frame) => frame.opcode)).toEqual([1, 1, 1, FrameType.AuthRequest]);
    } finally {
      await disconnectWifiDevice("192.0.2.1:18080");
    }
    expect(socket.closed).toBe(true);
  });
}

test("Hello timeout is bounded and closes the failed socket without authenticating", async () => {
  socket = new FakeSocket();
  await expect(connectWifiDevice("192.0.2.2", 18080, "000000", 3)).rejects.toThrow("等待 Wi-Fi 响应超时");
  expect(socket.requests.map((frame) => frame.opcode)).toEqual([1, 1, 1]);
  expect(socket.closed).toBe(true);
});

test("peer close is not retried as a Hello timeout", async () => {
  socket = new FakeSocket();
  socket.onRequest = () => socket.close();
  await expect(connectWifiDevice("192.0.2.3", 18080, "000000", 3)).rejects.toThrow();
  expect(socket.requests).toHaveLength(1);
  expect(socket.closed).toBe(true);
});


test("concurrent usage reads keep each three-page snapshot together", async () => {
  socket = new FakeSocket();
  let token = 0;
  const pages: number[] = [];
  socket.onRequest = (frame) => {
    const respond = (opcode: number, payload: number[]) => socket.receive(
      encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))),
    );
    if (frame.opcode === FrameType.Hello) {
      respond(FrameType.HelloAck, [1, 0, 0, 4, 0, 65, 66, 48, 49]);
    } else if (frame.opcode === FrameType.AuthRequest) {
      respond(FrameType.AuthResult, [0]);
    } else if (frame.opcode === FrameType.StartStream) {
      expect(pages).toEqual([0, 1, 2, 0, 1, 2]);
      respond(FrameType.Ack, []);
    } else if (frame.opcode === FrameType.GetUsageTime) {
      const page = frame.payload[0];
      pages.push(page);
      if (page === 0) token += 1;
      else expect(frame.payload[1]).toBe(token);
      const payload = new Array<number>(28).fill(0);
      payload[0] = page;
      payload[1] = 1;
      payload[2] = 1;
      payload[3] = token;
      payload[8] = token;
      // Defer replies so concurrent callers have time to overlap.
      setTimeout(() => respond(FrameType.UsageTime, payload), 0);
    }
  };
  try {
    await connectWifiDevice("192.0.2.4", 18080, "000000", 1);
    const result = await Promise.all([
      getWifiUsageTime("192.0.2.4:18080"),
      getWifiUsageTime("192.0.2.4:18080"),
      startWifiStream("192.0.2.4:18080"),
    ]);
    expect(pages).toEqual([0, 1, 2, 0, 1, 2]);
    expect(result.slice(0, 2).map(value => value!.totalSeconds)).toEqual([1, 2]);
  } finally {
    await disconnectWifiDevice("192.0.2.4:18080");
  }
});

for (const failure of ["write", "socket-error"] as const) {
  test(`${failure} closes the session and rejects pending reads without waiting for EOF`, async () => {
    socket = new FakeSocket();
    socket.onRequest = frame => {
      const reply = (opcode: number, payload: number[]) => socket.receive(
        encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))),
      );
      if (frame.opcode === FrameType.Hello) reply(FrameType.HelloAck, [1, 0, 0, 4, 0, 65, 66, 48, 49]);
      else if (frame.opcode === FrameType.AuthRequest) reply(FrameType.AuthResult, [0]);
      else if (failure === "write") throw new Error("Broken pipe");
      else queueMicrotask(() => socket.fail());
    };
    await connectWifiDevice("192.0.2.5", 18080, "000000", 1);
    await expect(getWifiUsageTime("192.0.2.5:18080")).rejects.toThrow();
    expect(socket.closed).toBe(true);
    const writes = socket.requests.length;
    await expect(startWifiStream("192.0.2.5:18080")).rejects.toThrow("会话不存在");
    expect(socket.requests).toHaveLength(writes);
  });
}


test("late frames and errors from a replaced socket cannot affect the new session", async () => {
  const { subscribeTransportEvents } = await import("../miniprogram/transports/transport-events");
  const events: unknown[] = [];
  const unsubscribe = subscribeTransportEvents(event => events.push(event));
  const endpoint = "192.0.2.6:18080";
  function readySocket() {
    const peer = new FakeSocket();
    peer.onRequest = frame => {
      let opcode: number;
      let payload: number[];
      if (frame.opcode === FrameType.Hello) {
        opcode = FrameType.HelloAck; payload = [1, 0, 0, 4, 0, 65, 66, 48, 49];
      } else if (frame.opcode === FrameType.AuthRequest) {
        opcode = FrameType.AuthResult; payload = [0];
      } else {
        opcode = FrameType.Ack; payload = [];
      }
      peer.receive(encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))));
    };
    return peer;
  }
  try {
    socket = readySocket();
    const old = socket;
    await connectWifiDevice("192.0.2.6", 18080, "000000", 1);
    socket = readySocket();
    await connectWifiDevice("192.0.2.6", 18080, "000000", 1);
    events.length = 0;
    const status = encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(
      1, FrameType.Status, 128, [1, 4, 42, 0, 0, 0, 82, 0, 0, 1],
    )));
    old.receive(status);
    old.fail();
    old.close();
    expect(events).toEqual([]);
    expect(socket.closed).toBe(false);
    socket.receive(status);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "status", payload: { sessionId: `wifi:${endpoint}` } });
    await startWifiStream(endpoint);
  } finally {
    unsubscribe();
    await disconnectWifiDevice(endpoint);
  }
});

/**
 * 对真实 Wi-Fi 传输执行握手，其余帧交给本用例模拟。
 * @param onHistory 对已写入的历史帧发送模拟响应。
 * @returns 使用假套接字的当前设备。
 */
async function connectHistorySocket(onHistory: (frame: DeviceFrame, respond: (opcode: number, payload: ArrayLike<number>) => void) => void) {
  const host = "192.0.2.7";
  socket = new FakeSocket();
  socket.onRequest = (frame) => {
    const respond = (opcode: number, payload: ArrayLike<number>) => socket.receive(
      encodeWifiEnvelope(encodeDeviceFrame(createDeviceFrame(1, opcode, frame.seq, payload))),
    );
    switch (frame.opcode) {
      case FrameType.Hello:
        respond(FrameType.HelloAck, [1, 0, 0, 4, 0, 65, 66, 48, 49]);
        return;
      case FrameType.AuthRequest:
        respond(FrameType.AuthResult, [0]);
        return;
      default:
        onHistory(frame, respond);
    }
  };
  return connectWifiDevice(host, 18080, "000000", 1);
}

for (const succeeds of [true, false]) {
  test(succeeds ? "Wi-Fi 导出 OPEN 用原序号重发并接受延迟应答" : "Wi-Fi 导出 OPEN 超时最多发三次", async () => {
    const opens: DeviceFrame[] = [];
    const { address: endpoint } = await connectHistorySocket((frame, respond) => {
      expect(frame.opcode).toBe(FrameType.HistoryExportOpen);
      opens.push(frame);
      if (succeeds && opens.length === 3) {
        respond(FrameType.HistoryExportOpened, [...opens[0].payload.subarray(0, 4), 50]);
      }
    });
    nodeMock.timers.enable({ apis: ["setTimeout"] });
    try {
      const opening = createWifiHistoryExport(endpoint).open(0x12345678, true);
      const done = succeeds ? opening : assert.rejects(opening, /等待 Wi-Fi 响应超时/);
      await setImmediate();
      nodeMock.timers.tick(3_999);
      expect(opens).toHaveLength(1);
      nodeMock.timers.tick(1);
      await setImmediate();
      expect(opens).toHaveLength(2);
      nodeMock.timers.tick(4_000);
      await setImmediate();
      if (!succeeds) nodeMock.timers.tick(4_000);
      await done;
      expect(opens).toHaveLength(3);
      expect(socket.connected).toBe(1);
      expect(opens.map(({ seq }) => seq)).toEqual([opens[0].seq, opens[0].seq, opens[0].seq]);
      expect(opens.map(({ payload }) => Array.from(payload))).toEqual(
        new Array(3).fill([0x78, 0x56, 0x34, 0x12, 1]),
      );
    } finally {
      nodeMock.timers.reset();
      await disconnectWifiDevice(endpoint);
    }
  });
}

for (const mode of ["明确拒绝", "写失败", "断连"] as const) {
  test(`Wi-Fi 导出 OPEN 遇到${mode}只发送一次`, async () => {
    let opens = 0;
    const { address: endpoint } = await connectHistorySocket((frame, respond) => {
      expect(frame.opcode).toBe(FrameType.HistoryExportOpen);
      opens += 1;
      if (mode === "明确拒绝") respond(FrameType.Error, [FrameType.HistoryExportOpen, 1]);
      else if (mode === "写失败") throw new Error("Broken pipe");
      else socket.close();
    });
    try {
      const expected = mode === "明确拒绝" ? "快照已失效" : mode === "写失败" ? "Broken pipe" : "已断开";
      await expect(createWifiHistoryExport(endpoint).open(0x12345678, true)).rejects.toThrow(expected);
      expect(opens).toBe(1);
    } finally {
      await disconnectWifiDevice(endpoint);
    }
  });
}

/** Callback arguments for the fake WeChat file provider. */
interface FileOperation<TResult> {
  /** Path whose contents this operation uses. */
  filePath: string;
  /** Reports successful completion. */
  success: (result: TResult) => void;
  /** Reports the file operation's error. */
  fail: (error: Error) => void;
}

/** Optional failures and deferred appends used by the export lifecycle regressions. */
interface LogExportFileHooks {
  /** Supplies an error for a write to the given path. */
  writeError?: (path: string) => Error | undefined;
  /** Supplies an error before a storage entry is deleted. */
  removeError?: () => Error | undefined;
  /** Receives the callback that confirms a file append. */
  deferAppend?: (complete: () => void) => void;
}

/**
 * Installs the WeChat file and checkpoint operations used by the real export task.
 * @param files Initial file bytes, updated as the exporter writes.
 * @param storage Initial persisted checkpoint, updated by export actions.
 * @param hooks Optional I/O failures or deferred acknowledgements.
 * @returns A function that restores the previous WeChat runtime.
 */
function installLogExportRuntime(
  files: Map<string, Uint8Array>,
  storage: Map<string, unknown>,
  hooks: LogExportFileHooks,
): () => void {
  const wxProperty = Object.getOwnPropertyDescriptor(globalThis, "wx");
  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    value: {
      env: { USER_DATA_PATH: "/memory" },
      getRandomValues: async () => ({ randomValues: u32Le(3).buffer }),
      onAppHide: () => undefined,
      offAppHide: () => undefined,
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: unknown) => storage.set(key, value),
      removeStorageSync: (key: string) => {
        const error = hooks.removeError?.();
        if (error) throw error;
        storage.delete(key);
      },
      getFileSystemManager: () => ({
        readFile: ({ filePath, success, fail }: FileOperation<{ data: ArrayBuffer }>) => {
          const content = files.get(filePath);
          if (content) success({ data: Uint8Array.from(content).buffer });
          else fail(new Error("文件不存在"));
        },
        writeFile: ({ filePath, data, success, fail }: FileOperation<void> & { data: ArrayBuffer }) => {
          const error = hooks.writeError?.(filePath);
          if (error) fail(error);
          else {
            files.set(filePath, new Uint8Array(data).slice());
            success();
          }
        },
        appendFile: ({ filePath, data, success }: FileOperation<void> & { data: ArrayBuffer }) => {
          files.set(filePath, Buffer.concat([files.get(filePath) ?? new Uint8Array(), new Uint8Array(data)]));
          if (hooks.deferAppend) hooks.deferAppend(success);
          else success();
        },
        unlink: ({ filePath, success }: FileOperation<void>) => {
          files.delete(filePath);
          success();
        },
      }),
    },
  });
  return () => {
    if (wxProperty) Object.defineProperty(globalThis, "wx", wxProperty);
    else Reflect.deleteProperty(globalThis, "wx");
  };
}

test("read-complete XLSX can finish offline after a failure and survives a checkpoint cleanup error", async () => {
  const { logExportTask } = await import("../miniprogram/services/log-export-task");
  const profile = {
    sessionId: "wifi:1",
    transport: "wifi" as const,
    address: "192.0.2.29:18080",
    alias: "急救室",
    advertisedName: "TS-3003E",
    protocolVersion: "1.0",
    profileId: 1,
    firmware: "1.0.0",
    productNumber: "TS-3003E01234567",
  };
  const path = "/memory/finished.xlsx";
  const rowsPath = `${path}.rows.jsonl.tmp`;
  const rows = new TextEncoder().encode('["已提交记录"]\n');
  const files = new Map<string, Uint8Array>([[path, new Uint8Array()], [rowsPath, rows]]);
  const deviceKey = logExportDeviceKey(profile);
  const checkpointKey = `tsyd-smartlink.log-export.v1:${encodeURIComponent(deviceKey)}`;
  const storage = new Map<string, unknown>([[checkpointKey, {
    version: 2,
    deviceKey,
    snapshotToken: 3,
    filePath: path,
    format: "xlsx",
    cursor: null,
    committedBytes: rows.length,
    readComplete: true,
    scanned: 1,
    matched: 1,
    total: 400,
    activeElapsedMs: 23,
    filters: { startDate: "", endDate: "", level: "all" },
    context: { ...profile, deviceAlias: profile.alias },
    status: "interrupted",
  }]]);
  let failWrite = true;
  let failCleanup = true;
  const restoreRuntime = installLogExportRuntime(files, storage, {
    writeError: (filePath) => failWrite && filePath === path ? new Error("磁盘空间不足") : undefined,
    removeError: () => failCleanup ? new Error("无法清理断点") : undefined,
  });
  try {
    assert.equal(logExportTask.restore(profile).status, "interrupted");
    const first = logExportTask.resume();
    assert.equal(logExportTask.getSnapshot().status, "preparing");
    await logExportTask.cancel();
    await first;
    assert.equal(logExportTask.getSnapshot().status, "interrupted");
    assert.equal(logExportTask.getSnapshot().readComplete, true);
    assert.deepEqual(files.get(rowsPath), rows);
    assert.ok(storage.has(checkpointKey));

    failWrite = false;
    await logExportTask.resume();
    assert.equal(logExportTask.getSnapshot().status, "finished");
    assert.match(String(logExportTask.getSnapshot().error), /无法清理断点/);
    assert.equal(files.has(rowsPath), false);
    assert.ok(storage.has(checkpointKey));
    await logExportTask.cancel();
    const workbook = XLSX.read(files.get(path), { type: "array" });
    assert.equal(XLSX.utils.sheet_to_json(workbook.Sheets["设备日志"], { header: 1 }).length, 2);

    failCleanup = false;
    logExportTask.acknowledgeFinished();
    assert.equal(logExportTask.getSnapshot().status, "idle");
    assert.equal(storage.has(checkpointKey), false);
    assert.ok(files.has(path));
  } finally {
    restoreRuntime();
  }
});

test("暂停和取消不会在批次落盘后闪回运行中，续传只读取未提交的记录", async () => {
  const { logExportTask } = await import("../miniprogram/services/log-export-task");
  const fixture = fixtures[0];
  const indices: number[] = [];
  const profile = await connectHistorySocket((frame, respond) => {
    switch (frame.opcode) {
      case FrameType.HistoryExportOpen:
        respond(FrameType.HistoryExportOpened, [...frame.payload.subarray(0, 4), 1]);
        return;
      case FrameType.HistoryExportDay:
        respond(FrameType.LogDay, [...u16Le(1), 1, ...u32Le(fixture.key), ...u32Le(2)]);
        return;
      case FrameType.HistoryExportClose:
        respond(FrameType.Ack, []);
        return;
      case FrameType.HistoryExportRead:
        indices.push(readU32Le(frame.payload, 12));
        for (const [opcode, fragments] of [
          [FrameType.HistoryExportData, fixture.data],
          [FrameType.HistoryExportEnd, [fixture.end]],
        ] as const) {
          for (const fragment of fragments) {
            const bytes = Buffer.from(fragment, "hex");
            bytes.set(frame.payload.subarray(4, 8));
            respond(opcode, bytes);
          }
        }
        return;
      default:
        throw new Error(`Unexpected opcode ${frame.opcode}`);
    }
  });
  const files = new Map<string, Uint8Array>();
  const storage = new Map<string, unknown>();
  const pendingAppends: Array<() => void> = [];
  const restoreRuntime = installLogExportRuntime(files, storage, {
    deferAppend: (complete) => { pendingAppends.push(complete); },
  });
  const statuses: string[] = [];
  const unsubscribe = logExportTask.subscribe(({ status }) => { statuses.push(status); });
  try {
    const started = logExportTask.start(profile, { startDate: "", endDate: "", level: "all" }, "csv", 2);
    await setImmediate();
    assert.equal(pendingAppends.length, 1);
    logExportTask.pause();
    const pauseIndex = statuses.length - 1;
    pendingAppends.shift()?.();
    await started;
    assert.deepEqual(statuses.slice(pauseIndex), ["pausing", "paused"]);
    assert.equal(logExportTask.getSnapshot().scanned, 1);
    assert.equal(logExportTask.getSnapshot().matched, 1);

    const resumed = logExportTask.resume(profile);
    await setImmediate();
    assert.equal(pendingAppends.length, 1);
    await logExportTask.cancel();
    const cancelIndex = statuses.length - 1;
    pendingAppends.shift()?.();
    await resumed;
    assert.deepEqual(statuses.slice(cancelIndex), ["canceling", "idle"]);
    assert.deepEqual(indices, [1, 0]);
    assert.equal(storage.size, 0);
    assert.equal(files.size, 0);
  } finally {
    unsubscribe();
    await disconnectWifiDevice(profile.address);
    restoreRuntime();
  }
});

for (const failedRequest of [FrameType.HistoryExportDay, FrameType.HistoryExportRead]) {
  test(`读取操作 0x${failedRequest.toString(16)} 返回过期时，续开确认前保留已提交文件和断点`, async () => {
    const { logExportTask } = await import("../miniprogram/services/log-export-task");
    const date = fixtures[0].key;
    let openingCount = 0;
    const profile = await connectHistorySocket((frame, respond) => {
      switch (frame.opcode) {
        case FrameType.HistoryExportOpen:
          assert.equal(frame.payload[4], 1);
          openingCount += 1;
          if (openingCount === 2) respond(FrameType.Error, [FrameType.HistoryExportOpen, 1]);
          else respond(FrameType.HistoryExportOpened, [...frame.payload.subarray(0, 4), 1]);
          return;
        case FrameType.HistoryExportDay:
          if (failedRequest === frame.opcode) respond(FrameType.Error, [frame.opcode, 1]);
          else respond(FrameType.LogDay, [...u16Le(1), 1, ...u32Le(date), ...u32Le(2)]);
          return;
        case FrameType.HistoryExportRead:
          assert.equal(failedRequest, frame.opcode);
          respond(FrameType.HistoryExportEnd, [...frame.payload.subarray(4, 8), 1, 0, 0, 0, 0xff, 0xff]);
          return;
        case FrameType.HistoryExportClose:
          respond(FrameType.Ack, []);
          return;
        default:
          throw new Error(`Unexpected opcode ${frame.opcode}`);
      }
    });
    const filePath = "/memory/resumable.csv";
    const bytes = new TextEncoder().encode("已有记录\r\n");
    const files = new Map<string, Uint8Array>([[filePath, bytes]]);
    const deviceKey = logExportDeviceKey(profile);
    const key = `tsyd-smartlink.log-export.v1:${encodeURIComponent(deviceKey)}`;
    const previous = {
      version: 2,
      deviceKey,
      snapshotToken: 3,
      filePath,
      format: "csv",
      cursor: { dayIndex: 0, recordOffset: 1, dateYyyymmdd: date, snapshotRecordCount: 2 },
      committedBytes: bytes.length,
      readComplete: false,
      scanned: 1,
      matched: 1,
      total: 2,
      activeElapsedMs: 1,
      filters: { startDate: "", endDate: "", level: "all" },
      context: { ...profile, deviceAlias: profile.alias },
      status: "interrupted",
    };
    const storage = new Map<string, unknown>([[key, previous]]);
    const restoreRuntime = installLogExportRuntime(files, storage, {});
    try {
      await logExportTask.resume(profile);
      assert.equal(logExportTask.getSnapshot().status, "interrupted");
      assert.equal(logExportTask.getSnapshot().matched, 1);
      assert.deepEqual(files.get(filePath), bytes);
      const saved = storage.get(key);
      assert.ok(saved && typeof saved === "object" && "snapshotToken" in saved && "cursor" in saved);
      assert.equal(saved.snapshotToken, previous.snapshotToken);
      assert.deepEqual(saved.cursor, previous.cursor);

      await logExportTask.resume(profile);
      assert.equal(logExportTask.getSnapshot().failure, "history-changed");
      assert.equal(files.has(filePath), false);
      assert.equal(storage.has(key), false);
      logExportTask.acknowledgeFinished();
    } finally {
      await disconnectWifiDevice(profile.address);
      restoreRuntime();
    }
  });
}
