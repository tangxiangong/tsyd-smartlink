import assert from "node:assert/strict";
import test from "node:test";
import { LogOperationQueue } from "../miniprogram/transports/log-operation-queue";
import { requestAfterWriteStarts } from "../miniprogram/transports/request-write-lifecycle";

test("disconnect before onStart rejects without creating a response wait", async () => {
  let responseWaits = 0;
  let clears = 0;
  const request = requestAfterWriteStarts(
    async () => { throw new Error("disconnected-before-write"); },
    async () => { responseWaits += 1; return 1; },
    () => { clears += 1; },
  );

  await assert.rejects(request, /disconnected-before-write/);
  assert.equal(responseWaits, 0);
  assert.equal(clears, 1);
});

test("disconnect after onStart rejects the active response wait", async () => {
  let rejectResponse: ((error: Error) => void) | undefined;
  const request = requestAfterWriteStarts(
    async (onStart) => { onStart(); },
    () => new Promise<number>((_resolve, reject) => { rejectResponse = reject; }),
    () => undefined,
  );

  await new Promise((resolve) => setTimeout(resolve, 0));
  rejectResponse?.(new Error("disconnected-after-write"));
  await assert.rejects(request, /disconnected-after-write/);
});

test("write failure after onStart clears and settles the pending response", async () => {
  let rejectResponse: ((error: Error) => void) | undefined;
  let clears = 0;
  const request = requestAfterWriteStarts(
    async (onStart) => {
      onStart();
      throw new Error("write-failed");
    },
    () => new Promise<number>((_resolve, reject) => { rejectResponse = reject; }),
    (error) => {
      clears += 1;
      rejectResponse?.(error instanceof Error ? error : new Error(String(error)));
    },
  );

  await assert.rejects(request, /write-failed/);
  assert.equal(clears, 1);
});

test("a failed request releases the session queue for the next request", async () => {
  const queue = new LogOperationQueue();
  const first = queue.run(() => requestAfterWriteStarts(
    async () => { throw new Error("first-write-failed"); },
    async () => 1,
    () => undefined,
  ));
  const second = queue.run(() => requestAfterWriteStarts(
    async (onStart) => { onStart(); },
    async () => 2,
    () => undefined,
  ));

  await assert.rejects(first, /first-write-failed/);
  assert.equal(await second, 2);
});
