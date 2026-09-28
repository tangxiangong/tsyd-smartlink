import { expect, test } from "bun:test";
import { createHelpWindowController, type HelpWindowDependencies, type HelpWindowState } from "../src/lib/help-window";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 30 && !condition(); i++) await Promise.resolve();
  expect(condition()).toBe(true);
}

function fixture(timeout = 1_000) {
  const calls: string[] = [];
  const updates: HelpWindowState[] = [];
  let exists = false;
  let ready: (() => void) | undefined;
  let fail: ((error: string) => void) | undefined;
  let updateGate: ReturnType<typeof deferred> | null = null;
  type Handle = NonNullable<Awaited<ReturnType<HelpWindowDependencies["find"]>>>;
  const handle: Handle = {
    emitTo: async (_target, _event, state) => {
      updates.push(state as HelpWindowState);
      if (updateGate) { const gate = updateGate; updateGate = null; await gate.promise; }
    },
    unminimize: async () => { calls.push("unminimize"); },
    setFocus: async () => { calls.push("focus"); },
    show: async () => { calls.push("show"); },
    destroy: async () => { calls.push("destroy"); exists = false; },
    once: async (_name, listener) => {
      fail = error => listener({ event: "tauri://error", id: 1, payload: error } as never);
      return () => { fail = undefined; calls.push("unlisten-error"); };
    },
  };
  const dependencies: HelpWindowDependencies = {
    available: () => true,
    find: async () => { calls.push("find"); return exists ? handle : null; },
    create: () => { calls.push("create"); exists = true; return handle; },
    onReady: async listener => {
      ready = listener;
      return () => { ready = undefined; calls.push("unlisten-ready"); };
    },
    readyTimeoutMs: timeout,
  };
  return {
    calls, updates, dependencies, controller: createHelpWindowController(dependencies),
    hasErrorListener: () => Boolean(fail),
    ready: () => ready?.(), fail: (error: string) => fail?.(error),
    holdUpdate: () => { updateGate = deferred(); return updateGate; },
  };
}

const initial = { locale: "zh-CN", theme: "system", topic: "start" } as const;

test("concurrent help requests create one window and wait for its content before reuse", async () => {
  const f = fixture();
  const first = f.controller.open(initial);
  const sync = f.controller.sync({ locale: "en", theme: "dark" });
  const second = f.controller.open({ locale: "en", theme: "dark", topic: "support" });
  await until(f.hasErrorListener);
  expect(f.calls.filter(call => call === "create")).toHaveLength(1);
  expect(f.updates).toHaveLength(0);
  expect(f.calls).not.toContain("show");
  f.ready();
  await Promise.all([first, sync, second]);
  expect(f.calls.filter(call => call === "create")).toHaveLength(1);
  expect(f.updates).toEqual([
    { locale: "en", theme: "dark" },
    { locale: "en", theme: "dark", topic: "support" },
  ]);
  expect(f.calls).toContain("unminimize");
  expect(f.calls).toContain("unlisten-ready");
  expect(f.calls).toContain("unlisten-error");
});

test("preference updates cannot overtake an in-flight help navigation", async () => {
  const f = fixture();
  const first = f.controller.open(initial);
  await until(f.hasErrorListener);
  f.ready();
  await first;
  const gate = f.holdUpdate();
  const navigate = f.controller.open({ ...initial, topic: "history" });
  await until(() => f.updates.length === 1);
  const sync = f.controller.sync({ locale: "en", theme: "dark" });
  await Promise.resolve();
  await Promise.resolve();
  expect(f.updates).toHaveLength(1);
  gate.resolve();
  await Promise.all([navigate, sync]);
  expect(f.updates.at(-1)).toEqual({ locale: "en", theme: "dark" });
});

test("a failed creation releases listeners and does not poison a queued retry", async () => {
  const f = fixture();
  const first = f.controller.open(initial);
  const rejection = first.catch(error => error);
  const retry = f.controller.open(initial);
  await until(f.hasErrorListener);
  f.fail("creation failed");
  expect(await rejection).toBe("creation failed");
  await until(() => f.calls.filter(call => call === "create").length === 2 && f.hasErrorListener());
  f.ready();
  await retry;
  expect(f.calls.filter(call => call === "destroy")).toHaveLength(1);
  expect(f.calls.filter(call => call === "unlisten-ready")).toHaveLength(2);
  expect(f.calls.filter(call => call === "unlisten-error")).toHaveLength(2);
});

test("a help page that never becomes ready is destroyed and can be reopened", async () => {
  const f = fixture(5);
  await expect(f.controller.open(initial)).rejects.toThrow("did not become ready");
  expect(f.calls).toContain("destroy");
  expect(f.hasErrorListener()).toBe(false);
  const retry = f.controller.open(initial);
  await until(f.hasErrorListener);
  f.ready();
  await retry;
  expect(f.calls.filter(call => call === "create")).toHaveLength(2);
});

test("browser preview skips native preference sync and reports unavailable help", async () => {
  const f = fixture();
  f.dependencies.available = () => false;
  await f.controller.sync({ locale: "en", theme: "system" });
  await expect(f.controller.open(initial)).rejects.toThrow("desktop application");
  expect(f.calls).toEqual([]);
});
