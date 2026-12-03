/** 以原生客户端共用的设备线格式样本覆盖三类产品的无线导出。 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import fixtures from "../../tests/fixtures/wireless-history-export.json";
import { createCprFrame, FrameType, type CprFrame } from "../miniprogram/protocol/cpr-protocol";
import { readU32Le, u16Le, u32Le } from "../miniprogram/protocol/device-protocol";
import {
  decodeHistoryExportFragment, decodeHistoryExportRecords, encodeHistoryExportRead, HistoryExportRejectedError, validateHistoryExportEnd,
} from "../miniprogram/protocol/history-export";
import type { HistoryPageRequest } from "../miniprogram/services/history-page";
import { createWirelessHistoryExport, createWirelessHistoryPageReader, type HistoryExportFrameListener, type HistoryExportLink } from "../miniprogram/transports/history-export-transport";
import { LogOperationQueue } from "../miniprogram/transports/log-operation-queue";

for (const fixture of fixtures) {
  test(`无线导出 Profile ${fixture.profile} 的批次编码、重组和完整性`, () => {
    const range = { key: fixture.key, highIndex: fixture.highIndex, count: fixture.count };
    assert.equal(Buffer.from(encodeHistoryExportRead(fixture.token, fixture.batch, range)).toString("hex"), fixture.read);
    const body = Buffer.concat(fixture.data.map((data, index) =>
      decodeHistoryExportFragment(Buffer.from(data, "hex"), index)));
    const end = Buffer.from(fixture.end, "hex");
    validateHistoryExportEnd(end, fixture.count, fixture.data.length, body);
    const records = decodeHistoryExportRecords(body, range, fixture.profile);
    assert.deepEqual(records.map(record => record.code), fixture.codes);
    assert.deepEqual(records.map(record => record.recordIndex), fixture.codes.map((_, index) => fixture.highIndex - index));
    assert.equal(Boolean(records[0].injection), fixture.profile === 3);
    end[8] ^= 1;
    assert.throws(() => validateHistoryExportEnd(end, fixture.count, fixture.data.length, body));
  });
}

/** 输液泵双记录样本，测试两个完整记录及其中一条匹配筛选的情况。 */
const retryFixture = fixtures[1];

/** 从固定日期的第一批筛选样本中的首个事件。 */
const retryPage: HistoryPageRequest = {
  requestId: 1,
  cursor: null,
  filters: { startDate: "2026-12-02", endDate: "2026-12-02", level: "all", eventCode: retryFixture.codes[0] },
};

/**
 * 驱动真实批量导出逻辑，同时由测试决定每次 READ 的响应。
 * @param onRead 每个 READ 起写后的处理函数，收到请求和设备回送函数。
 * @param beforeClose 可在释放设备快照前模拟 CLOSE 写入失败。
 * @returns 共享设备连接、导出读取器和按发送顺序记录的请求。
 */
function createBatchPeer(
  onRead: (request: CprFrame, respond: (frame: CprFrame) => void) => void,
  beforeClose?: () => void,
) {
  const queue = new LogOperationQueue();
  const requests: CprFrame[] = [];
  let listener: HistoryExportFrameListener | null = null;
  let seq = 0;
  let activeToken: number | null = null;
  const profileId = retryFixture.profile;

  const link: HistoryExportLink = {
    profileId,
    snapshot: { binding: null },
    isCurrent: () => true,
    nextSeq: () => ++seq,
    run: (operation) => queue.run(operation),
    request: async (type, payload, expected, requestSeq, beforeWrite) => {
      beforeWrite?.(() => undefined);
      const assigned = requestSeq ?? ++seq;
      requests.push(createCprFrame(type, assigned, payload, profileId));
      if (type === FrameType.HistoryExportOpen) {
        const token = readU32Le(payload, 0);
        if (activeToken !== null && activeToken !== token) throw new HistoryExportRejectedError(3);
        activeToken = token;
        return createCprFrame(expected, assigned, [...payload.subarray(0, 4), retryFixture.count], profileId);
      }
      if (type === FrameType.HistoryExportDay) {
        return createCprFrame(expected, assigned, [
          ...u16Le(1), 1, ...u32Le(retryFixture.key), ...u32Le(retryFixture.highIndex + 1),
        ], profileId);
      }
      assert.equal(type, FrameType.HistoryExportClose);
      beforeClose?.();
      if (readU32Le(payload, 0) === activeToken) activeToken = null;
      return createCprFrame(expected, assigned, [], profileId);
    },
    write: async (frame, onStart) => {
      onStart();
      requests.push(frame);
      if (frame.frameType === FrameType.HistoryExportRead) {
        onRead(frame, (response) => listener?.(response));
      }
    },
    listen: (next) => {
      listener = next;
      return () => { if (listener === next) listener = null; };
    },
  };
  return { reader: createWirelessHistoryExport(link), requests, link };
}

/**
 * 给金标分片或结束帧填入本次请求的批次标识。
 * @param type DATA 或 END。
 * @param hex 金标帧的十六进制载荷。
 * @param request 指定本次批次与序号的 READ。
 * @returns 带本次请求标识的模组响应。
 */
function batchReply(type: FrameType, hex: string, request: CprFrame): CprFrame {
  const payload = Uint8Array.from(Buffer.from(hex, "hex"));
  payload.set(request.payload.subarray(4, 8));
  return createCprFrame(type, request.seq, payload, request.profileId);
}

test("批量导出连续三次分片超时时重读原范围，只返回通过校验和筛选的一份结果", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const attempts: CprFrame[] = [];
  const { reader, requests } = createBatchPeer((request, respond) => {
    attempts.push(request);
    if (attempts.length === 4) {
      // Even a late response presented with the current sequence keeps its old batch identity.
      const stale = batchReply(FrameType.HistoryExportEnd, retryFixture.end, attempts[0]);
      respond({ ...stale, seq: request.seq });
    }
    respond(batchReply(FrameType.HistoryExportData, retryFixture.data[0], request));
    if (attempts.length < 4) return;
    respond(batchReply(FrameType.HistoryExportData, retryFixture.data[1], request));
    respond(batchReply(FrameType.HistoryExportEnd, retryFixture.end, request));
  });
  try {
    await reader.open(retryFixture.token, false);
    const progress: number[] = [];
    const reading = reader.readPage(retryPage, (received) => progress.push(received));
    await setImmediate();
    t.mock.timers.tick(7_999);
    assert.equal(attempts.length, 1);
    t.mock.timers.tick(1);
    await setImmediate();
    t.mock.timers.tick(8_000);
    await setImmediate();
    t.mock.timers.tick(8_000);
    const page = await reading;
    assert.equal(page.scannedRecords, 2);
    assert.deepEqual(page.records.map(({ code }) => code), [retryFixture.codes[0]]);
    assert.equal(page.nextCursor?.recordOffset, 2);
    assert.deepEqual(progress, [1, 0, 1, 0, 1, 0, 1, 2]);
    assert.equal(attempts.length, 4);
    assert.equal(new Set(attempts.map(({ payload }) => readU32Le(payload, 4))).size, 4);
    for (const { payload } of attempts) {
      const goldenRequest = Uint8Array.from(Buffer.from(retryFixture.read, "hex"));
      assert.equal(readU32Le(payload, 0), retryFixture.token);
      assert.deepEqual(payload.subarray(8), goldenRequest.subarray(8));
    }
    assert.deepEqual(requests.map(({ frameType }) => frameType), [
      FrameType.HistoryExportOpen, FrameType.HistoryExportDay, FrameType.HistoryExportRead,
      FrameType.HistoryExportClose, FrameType.HistoryExportOpen, FrameType.HistoryExportRead,
      FrameType.HistoryExportClose, FrameType.HistoryExportOpen, FrameType.HistoryExportRead,
      FrameType.HistoryExportClose, FrameType.HistoryExportOpen, FrameType.HistoryExportRead,
    ]);
    const opens = requests.filter(({ frameType }) => frameType === FrameType.HistoryExportOpen);
    assert.deepEqual(opens.map(({ payload }) => [readU32Le(payload, 0), payload[4]]),
      [[retryFixture.token, 0], [retryFixture.token, 1], [retryFixture.token, 1], [retryFixture.token, 1]]);
  } finally {
    t.mock.timers.reset();
  }
});

test("批量导出累计四次无响应时返回超时且不启动第五次", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { reader, requests } = createBatchPeer(() => undefined);
  try {
    await reader.open(retryFixture.token, false);
    const failure = assert.rejects(reader.readPage(retryPage), /等待设备日志批次响应超时/);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await setImmediate();
      t.mock.timers.tick(8_000);
    }
    await failure;
    assert.equal(requests.filter(({ frameType }) => frameType === FrameType.HistoryExportRead).length, 4);
    assert.equal(requests.filter(({ frameType }) => frameType === FrameType.HistoryExportClose).length, 3);
  } finally {
    t.mock.timers.reset();
  }
});

test("设备明确拒绝范围时不重绑快照", async () => {
  const rejectedEnd = "0000000002000000ffff";
  const { reader, requests } = createBatchPeer((request, respond) => {
    respond(batchReply(FrameType.HistoryExportEnd, rejectedEnd, request));
  });
  await reader.open(retryFixture.token, false);
  await assert.rejects(reader.readPage(retryPage), (error: unknown) =>
    error instanceof HistoryExportRejectedError && error.status === 2);
  assert.deepEqual(requests.map(({ frameType }) => frameType),
    [FrameType.HistoryExportOpen, FrameType.HistoryExportDay, FrameType.HistoryExportRead]);
});

test("暂停会中止等待中的批次且不重绑快照", async () => {
  const { reader, requests } = createBatchPeer(() => undefined);
  await reader.open(retryFixture.token, false);
  const pause = new Error("已暂停日志导出");
  const failure = assert.rejects(reader.readPage(retryPage), (error: unknown) => error === pause);
  await setImmediate();
  reader.interrupt(pause);
  await failure;
  assert.deepEqual(requests.map(({ frameType }) => frameType),
    [FrameType.HistoryExportOpen, FrameType.HistoryExportDay, FrameType.HistoryExportRead]);
});

test("文件导出 CLOSE 失败后，下一次列表 OPEN 要等旧绑定得到确认", async () => {
  let lostCloses = 2;
  const { reader, requests, link } = createBatchPeer(
    (request, respond) => {
      for (const fragment of retryFixture.data) respond(batchReply(FrameType.HistoryExportData, fragment, request));
      respond(batchReply(FrameType.HistoryExportEnd, retryFixture.end, request));
    },
    () => {
      if (lostCloses-- > 0) throw new Error("CLOSE 丢失");
    },
  );
  const wxProperty = Object.getOwnPropertyDescriptor(globalThis, "wx");
  const nextToken = retryFixture.token + 1;
  Object.defineProperty(globalThis, "wx", {
    configurable: true,
    value: { getRandomValues: async () => ({ randomValues: u32Le(nextToken).buffer }) },
  });
  try {
    await reader.open(retryFixture.token, false);
    await assert.rejects(reader.close(), /CLOSE 丢失/);
    const list = createWirelessHistoryPageReader(link);
    const request = { ...retryPage, pageSize: 2, scanSize: 2 };
    await assert.rejects(list.readPage(request, () => true, () => true), /CLOSE 丢失/);
    assert.deepEqual(requests.map(({ frameType }) => frameType),
      [FrameType.HistoryExportOpen, FrameType.HistoryExportClose, FrameType.HistoryExportClose]);
    const page = await list.readPage(request, () => true, () => true);
    assert.equal(page.scannedRecords, 2);
    assert.deepEqual(requests.slice(3).map(({ frameType }) => frameType), [
      FrameType.HistoryExportClose, FrameType.HistoryExportOpen, FrameType.HistoryExportDay,
      FrameType.HistoryExportRead, FrameType.HistoryExportClose,
    ]);
    assert.equal(readU32Le(requests[3].payload, 0), retryFixture.token);
    assert.equal(readU32Le(requests[4].payload, 0), nextToken);
  } finally {
    if (wxProperty) Object.defineProperty(globalThis, "wx", wxProperty);
    else Reflect.deleteProperty(globalThis, "wx");
  }
});

test("文件导出 CLOSE 补发后，旧 reader 无法关闭复用同一 token 的新 reader", async () => {
  let loseClose = true;
  const { reader, link, requests } = createBatchPeer(() => undefined, () => {
    if (loseClose) {
      loseClose = false;
      throw new Error("CLOSE 丢失");
    }
  });
  await reader.open(retryFixture.token, false);
  await assert.rejects(reader.close(), /CLOSE 丢失/);
  const resumed = createWirelessHistoryExport(link);
  await resumed.open(retryFixture.token, true);
  await reader.close();
  assert.deepEqual(requests.map(({ frameType }) => frameType), [
    FrameType.HistoryExportOpen, FrameType.HistoryExportClose,
    FrameType.HistoryExportClose, FrameType.HistoryExportOpen,
  ]);
  await resumed.close();
  assert.equal(requests[requests.length - 1]?.frameType, FrameType.HistoryExportClose);
  assert.equal(link.snapshot.binding, null);
});
