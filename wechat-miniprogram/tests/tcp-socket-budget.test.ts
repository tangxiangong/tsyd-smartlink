import assert from "node:assert/strict";
import test from "node:test";
import { TcpSocketBudget, TcpSocketBudgetError } from "../miniprogram/services/tcp-socket-budget";
import { lanDiscoveryCandidates, orderUnprobedHosts, probeLanDevice, runBoundedProbes } from "../miniprogram/services/lan-discovery";

test("rolling quota is shared across probes and connections and reserves four slots", () => {
  let now = 0;
  let calls = 0;
  const budget = new TcpSocketBudget(() => now);
  const create = () => ++calls;
  for (let i = 0; i < 16; i++) budget.create(create, true);
  assert.throws(() => budget.create(create, true), TcpSocketBudgetError);
  for (let i = 0; i < 4; i++) budget.create(create);
  assert.throws(() => budget.create(create), TcpSocketBudgetError);
  now = 299_999;
  assert.throws(() => budget.create(create), TcpSocketBudgetError);
  assert.equal(calls, 20);
  now = 300_000;
  budget.create(create, true);
  assert.equal(calls, 21);
});

test("expired entries release only their own slots", () => {
  let now = 0;
  const budget = new TcpSocketBudget(() => now);
  budget.create(() => null);
  now = 1000;
  for (let i = 0; i < 19; i++) budget.create(() => null);
  now = 300_000;
  budget.create(() => null);
  assert.throws(() => budget.create(() => null), TcpSocketBudgetError);
});

test("quota exhaustion stops the pool and is not reported as an absent device", async () => {
  let attempts = 0;
  await assert.rejects(runBoundedProbes([1, 2, 3, 4], async () => {
    attempts++;
    throw new TcpSocketBudgetError(300_000);
  }, { initialConcurrency: 1 }), TcpSocketBudgetError);
  assert.equal(attempts, 1);
});

test("later batches reach the whole subnet instead of repeating the first 16 hosts", async () => {
  let now = 0;
  const budget = new TcpSocketBudget(() => now);
  const candidates = lanDiscoveryCandidates("10.23.45.8", "255.255.255.0");
  const attempted = new Set<string>();
  for (let batch = 0; batch < 16; batch++) {
    try {
      await runBoundedProbes(orderUnprobedHosts(candidates), async (host) => {
        return probeLanDevice(host, 18080, { createSocket: () => budget.create(() => {
          attempted.add(host);
          let fail = (_error: { errMsg?: string }) => {};
          return {
            onError: (callback) => { fail = callback; },
            onClose: () => {}, onConnect: () => {}, onMessage: () => {},
            write: () => {}, close: () => {},
            connect: () => fail({ errMsg: "test unreachable" }),
          };
        }, true) });
      });
    } catch (error) {
      assert.ok(error instanceof TcpSocketBudgetError);
    }
    now += 300_000;
  }
  assert.equal(attempted.size, 253);
  assert.ok(attempted.has("10.23.45.150"));
});


test("quota guidance reaches the user instead of a generic network failure", async () => {
  const { userFacingErrorText } = await import("../miniprogram/services/user-facing-error");
  assert.match(userFacingErrorText(new TcpSocketBudgetError(120_000), "wifiScan"), /120 秒/);
});

test("a requested reconnect can probe its saved endpoint after scan quota exhaustion", async () => {
  const { tcpSocketBudget } = await import("../miniprogram/services/tcp-socket-budget");
  const runtime = globalThis as unknown as { wx: typeof wx };
  const original = runtime.wx;
  const originalCreate = tcpSocketBudget.create;
  const isolatedBudget = new TcpSocketBudget();
  tcpSocketBudget.create = isolatedBudget.create.bind(isolatedBudget);
  let nativeCalls = 0;
  runtime.wx = {
    createTCPSocket: () => {
      nativeCalls++;
      let fail = (_error: { errMsg?: string }) => {};
      return {
        onError: (callback: typeof fail) => { fail = callback; },
        onClose: () => {}, onConnect: () => {}, onMessage: () => {},
        write: () => {}, close: () => {},
        connect: () => fail({ errMsg: "test unreachable" }),
      };
    },
  } as unknown as typeof wx;
  try {
    while (true) {
      try { tcpSocketBudget.create(() => null, true); }
      catch (error) { assert.ok(error instanceof TcpSocketBudgetError); break; }
    }
    await assert.rejects(probeLanDevice("10.99.1.10"), TcpSocketBudgetError);
    await probeLanDevice("10.99.1.10", 18080, { forConnection: true });
    assert.equal(nativeCalls, 1);
  } finally {
    runtime.wx = original;
    tcpSocketBudget.create = originalCreate;
  }
});
