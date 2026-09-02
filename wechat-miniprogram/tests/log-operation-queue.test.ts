import assert from "node:assert/strict";
import test from "node:test";
import { LogOperationQueue } from "../miniprogram/transports/log-operation-queue";

test("log operations start one at a time and continue after a failure", async () => {
  const queue = new LogOperationQueue();
  const events: string[] = [];
  let releaseFirst: (() => void) | undefined;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const first = queue.run(async () => {
    events.push("first-start");
    await firstGate;
    events.push("first-end");
    throw new Error("cancelled");
  });
  const second = queue.run(async () => {
    events.push("second-start");
    events.push("second-end");
    return 2;
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ["first-start"]);
  releaseFirst?.();
  await assert.rejects(first, /cancelled/);
  assert.equal(await second, 2);
  assert.deepEqual(events, ["first-start", "first-end", "second-start", "second-end"]);
});
