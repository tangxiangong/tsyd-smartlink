import { expect, test } from "bun:test";
import { RuntimeLogBridge, commandContext, errorDetails, type RuntimeEvent } from "../src/lib/runtime-log";

const event: RuntimeEvent = { level: "ERROR", event: "ui.test", context: { deviceId: "device-a" }, fields: { message: "failure" } };

test("bridge retries early failures without reordering events", async () => {
  const received: string[] = [];
  let fail = true;
  let retries = 0;
  const bridge = new RuntimeLogBridge(async value => {
    if (fail) throw new Error("not ready");
    received.push(value.event);
  }, () => { retries++; });
  bridge.push(event);
  await bridge.flush();
  expect(bridge.unavailable).toBe(true);
  bridge.push({ ...event, event: "ui.second" });
  await bridge.flush();
  fail = false;
  await bridge.flush();
  expect(received).toEqual(["ui.test", "ui.second"]);
  expect(bridge.unavailable).toBe(false);
  expect(retries).toBeGreaterThan(0);
});

test("flush waits for an already in-flight event before restart", async () => {
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const bridge = new RuntimeLogBridge(() => barrier, () => {});
  bridge.push(event);
  let finished = false;
  const flush = bridge.flush().then(() => { finished = true; });
  await Promise.resolve();
  expect(finished).toBe(false);
  release();
  await flush;
  expect(finished).toBe(true);
});

test("bounded frontend queue reports losses after recovery", async () => {
  let fail = true;
  const received: RuntimeEvent[] = [];
  const bridge = new RuntimeLogBridge(async value => {
    if (fail) throw new Error("offline");
    received.push(value);
  }, () => {});
  for (let i = 0; i < 140; i++) bridge.push(event);
  await bridge.flush();
  expect(bridge.dropped).toBe(12);
  fail = false;
  await bridge.flush();
  expect(received).toHaveLength(129);
  expect(received.at(-1)?.fields.count).toBe(12);
});

test("command context includes only identity and never credentials or arbitrary payloads", () => {
  const context = commandContext("wifi_connect", { request: { host: "192.0.2.1", port: 9000, pairingPin: "123456", targetPassword: "synthetic-secret", payload: [1, 2] } });
  expect(context.deviceId).toBe("192.0.2.1:9000");
  expect(context.connectionId).toBeDefined();
  expect(context.operationId).not.toBe(commandContext("wifi_connect").operationId);
  const text = JSON.stringify(context);
  expect(text).not.toContain("123456");
  expect(text).not.toContain("synthetic-secret");
  expect(text).not.toContain("payload");
});

test("errors preserve bounded stacks and causes without serializing credential objects", () => {
  const error = new Error("outer", { cause: new Error("inner") });
  expect(errorDetails(error).stack).toContain("outer");
  expect((errorDetails(error).cause as Record<string, unknown>).message).toBe("inner");
  expect(errorDetails({ code: "failed", pairingPin: "123456", request: { password: "secret" } })).toEqual({ code: "failed" });
  error.cause = error;
  expect(JSON.stringify(errorDetails(error)).length).toBeLessThan(24000);
});


test("oversized and cyclic details cannot poison the IPC queue", async () => {
  const received: RuntimeEvent[] = [];
  const bridge = new RuntimeLogBridge(async value => { received.push(value); }, () => {});
  bridge.push({ ...event, fields: { message: "error", stack: "\n".repeat(40000) } });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  bridge.push({ ...event, fields: cyclic });
  bridge.push({ ...event, event: "ui.after" });
  await bridge.flush();
  expect(received).toHaveLength(3);
  expect(received[0]?.fields.truncated).toBe(true);
  expect(received[0]?.fields.message).toBe("error");
  expect(received[1]?.fields.serializationFailed).toBe(true);
  expect(received[2]?.event).toBe("ui.after");
});
