/** Exercise the native history controller with an in-memory desktop lock and device command endpoint. */
import { beforeEach, expect, mock, test } from "bun:test";
import type { DeviceProfile } from "../src/lib/device-kernel/types";
import { logExportDeviceKey, type LogExportCheckpoint } from "../src/lib/log-export-checkpoint";

/** Persisted checkpoint values shared by simulated desktop processes. */
const disk = new Map<string, string>();
/** Device locks currently held by a process. */
const lockedKeys = new Set<string>();
/** Records commands as they reach the simulated device or file backend. */
const commands: string[] = [];
/** Actions taken by the mocked host, overridden to suspend individual requests. */
const responses = new Map<string, () => unknown>();
/** Invoked before a desktop lease is returned, for tests that need a pending acquisition. */
let afterLock: (() => Promise<void>) | undefined;
/** Tracks when selecting a destination is allowed to begin. */
let chooseFile: () => Promise<string | undefined>;

mock.module("nsh", () => ({
  platform: { os: "macos" },
  Storage: {},
  signal<T>(initial: T) {
    let value = initial;
    return Object.assign(() => value, { set: (next: T) => { value = next; } });
  },
  computed: (fn: () => unknown) => fn,
  effect: (fn: () => unknown) => fn(),
  cleanup: () => {},
  batch: (fn: () => unknown) => fn(),
  untracked: (fn: () => unknown) => fn(),
}));

mock.module("tsyd-smartlink/native", () => ({
  SmartLink: {
    saveLogFile: () => chooseFile(),
    logExportPathKey: async (path: string) => path,
  },
  DesktopCheckpoints: {
    read: async () => [...disk].map(([key, value]) => ({ key, value })),
    async lock(key: string) {
      if (lockedKeys.has(key)) throw new Error("Another SmartLink process is using this log export");
      lockedKeys.add(key);
      await afterLock?.();
      return {
        savedValue: () => disk.get(key) ?? null,
        write: async (value: string | null) => {
          if (!lockedKeys.has(key)) throw new Error("Log export checkpoint lock is released");
          if (value === null) disk.delete(key);
          else disk.set(key, value);
        },
        release: () => { lockedKeys.delete(key); },
      };
    },
  },
}));

mock.module("../src/lib/runtime-host", () => ({
  runtimeAvailable: () => false,
  listen: async () => () => {},
  async invoke(command: string) {
    commands.push(command);
    const respond = responses.get(command);
    if (!respond) throw new Error(`Unexpected host command: ${command}`);
    return respond();
  },
}));

const { createCheckpoints, exportContext } = await import("../src/checkpoints");
const { createLogController } = await import("../src/log-controller");

/** A numbered device shares one checkpoint between its BLE and Wi-Fi sessions. */
const device: DeviceProfile = {
  sessionId: "ble:fixture", transport: "bluetooth", address: "fixture", trustedDeviceId: null,
  alias: "测试设备", advertisedName: "TS-3003E", protocolVersion: "1.0", profileId: 1,
  firmware: "1.0.0", productNumber: "TS-3003E00123456",
};
/** Checkpoint key shared by both fixture transports. */
const deviceKey = logExportDeviceKey(exportContext(device));
/** Fake ownership data returned when a fresh export file is opened. */
const fileOwnership = { stream: "owned-stream", workbook: null, workbookToken: null };
/** Empty successful list response from the mocked native endpoint. */
const listPage = { records: [], nextCursor: null, scannedRecords: 0 };

beforeEach(() => {
  disk.clear();
  lockedKeys.clear();
  commands.length = 0;
  responses.clear();
  afterLock = undefined;
  chooseFile = async () => "/tmp/test-logs.csv";
  responses.set("ble_load_log_storage", () => ({}));
  responses.set("start_machine_log_export", () => ({ committedBytes: 28, fileOwnership }));
  responses.set("truncate_machine_log_export", () => undefined);
  responses.set("abort_machine_log_export", () => undefined);
  responses.set("wireless_read_history_list_batch", () => listPage);
});

/**
 * Creates a connected controller with its logs tab ready to query.
 * @param checkpoints Storage for this simulated process, initialized before controller creation.
 * @param profile Connected device and transport for the test.
 * @returns The controller and checkpoint store, or rejects if the store cannot initialize.
 */
async function createController(checkpoints = createCheckpoints(), profile = device) {
  await checkpoints.initialize();
  let active = false;
  const controller = createLogController({
    profile: () => profile, active: () => active, connected: () => true, locale: () => "en",
    checkpoints, initialStorage: () => null, initialStorageStatus: () => "ready",
  });
  active = true;
  return { controller, checkpoints };
}

/**
 * Writes a paused Wi-Fi export with one validated record.
 * @param checkpoints Checkpoint store of the process creating the export.
 * @returns The stored checkpoint, or rejects if the lease or write fails.
 */
async function savePausedExport(checkpoints: ReturnType<typeof createCheckpoints>) {
  const value: LogExportCheckpoint = {
    version: 1, deviceKey, operationId: "paused-reference", path: "/tmp/paused.csv", format: "csv",
    fileOwnership, cursor: { dayIndex: 0, recordOffset: 1 }, committedBytes: 512,
    readComplete: false, scanned: 1, matched: 1, total: 5, activeElapsedMs: 400,
    filters: { startDate: "", endDate: "", level: "all" }, locale: "en",
    context: { ...exportContext(device), transport: "wifi", address: "127.0.0.1:18080" },
    status: "paused", wirelessSnapshotToken: 444,
  };
  const lease = await checkpoints.reserve(deviceKey);
  try {
    await checkpoints.save(value);
  } finally {
    lease.release();
  }
  return value;
}

test("a new history page preserves the paused snapshot saved by another desktop process", async () => {
  const { controller, checkpoints } = await createController();
  const paused = await savePausedExport(createCheckpoints());
  expect(checkpoints.readKey(deviceKey)).toBeNull();

  await controller.refresh();

  expect(commands).not.toContain("wireless_read_history_list_batch");
  expect(checkpoints.readKey(deviceKey)).toEqual(paused);
  expect(lockedKeys.size).toBe(0);
});

test("starting an export waits for the in-flight history list to release its device lease", async () => {
  const { controller } = await createController();
  const started = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let picked = false;
  chooseFile = async () => { picked = true; return undefined; };
  responses.set("wireless_read_history_list_batch", async () => {
    started.resolve();
    await closed.promise;
    return listPage;
  });

  const list = controller.refresh();
  await started.promise;
  const exportTask = controller.export.start("csv");
  expect(lockedKeys.size).toBe(1);
  expect(picked).toBe(false);
  closed.resolve();
  await Promise.all([list, exportTask]);

  expect(picked).toBe(true);
  expect(controller.export.error()).toBeNull();
  expect(lockedKeys.size).toBe(0);
});

test("a superseded list request never opens a snapshot after acquiring its lease", async () => {
  const { controller } = await createController();
  const started = Promise.withResolvers<void>();
  const acquired = Promise.withResolvers<void>();
  afterLock = async () => { started.resolve(); await acquired.promise; };

  const stale = controller.query("reset");
  await started.promise;
  const current = controller.query("reset");
  acquired.resolve();
  await Promise.all([stale, current]);

  expect(commands.filter(command => command === "wireless_read_history_list_batch")).toHaveLength(1);
  expect(controller.queryError()).toBe("");
  expect(lockedKeys.size).toBe(0);
});

test("pausing during a missing OPENED response closes the device and keeps the committed checkpoint", async () => {
  const { controller, checkpoints } = await createController();
  const opened = Promise.withResolvers<number>();
  const opening = Promise.withResolvers<void>();
  responses.set("wireless_open_history_export", () => { opening.resolve(); return opened.promise; });
  responses.set("wireless_close_history_export", () => { opened.reject("日志导出读取已取消"); });

  const task = controller.export.start("csv");
  await opening.promise;
  controller.export.pause();
  await task;

  expect(controller.export.phase()).toBe("paused");
  expect(controller.export.error()).toBeNull();
  expect(checkpoints.readKey(deviceKey)).toMatchObject({ status: "paused", scanned: 0, committedBytes: 28 });
  expect(commands.filter(command => command === "wireless_close_history_export")).toHaveLength(1);
  expect(commands).not.toContain("wireless_read_history_export");
  expect(commands).not.toContain("abort_machine_log_export");
});

test("pausing a resumed OPEN keeps its prior file bytes, cursor, and snapshot", async () => {
  const checkpoints = createCheckpoints();
  const saved = await savePausedExport(checkpoints);
  const opening = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<number>();
  responses.set("wireless_open_history_export", () => { opening.resolve(); return opened.promise; });
  responses.set("wireless_close_history_export", () => { opened.reject("日志导出读取已取消"); });
  const { controller } = await createController(checkpoints, { ...device, transport: "wifi", address: saved.context.address });

  controller.export.resume();
  await opening.promise;
  controller.export.pause();
  await Bun.sleep(0);

  expect(controller.export.phase()).toBe("paused");
  expect(controller.export.error()).toBeNull();
  expect(checkpoints.readKey(deviceKey)).toMatchObject({
    status: "paused", scanned: saved.scanned, committedBytes: saved.committedBytes,
    cursor: saved.cursor, wirelessSnapshotToken: saved.wirelessSnapshotToken,
  });
  expect(commands).toContain("truncate_machine_log_export");
  expect(commands).not.toContain("abort_machine_log_export");
});

test("an expired read keeps committed records until a resume OPEN confirms expiration", async () => {
  const checkpoints = createCheckpoints();
  const saved = await savePausedExport(checkpoints);
  const expired = "日志导出快照已失效，请重新导出";
  let opens = 0;
  responses.set("wireless_open_history_export", () => {
    if (++opens > 1) throw expired;
    return 50;
  });
  responses.set("wireless_read_history_export", () => { throw expired; });
  responses.set("wireless_close_history_export", () => undefined);
  const { controller } = await createController(checkpoints, { ...device, transport: "wifi", address: saved.context.address });

  controller.export.resume();
  await Bun.sleep(0);

  expect(controller.export.phase()).toBe("interrupted");
  expect(controller.export.checkpoint()).toMatchObject({
    committedBytes: saved.committedBytes, cursor: saved.cursor, wirelessSnapshotToken: saved.wirelessSnapshotToken,
  });
  expect(checkpoints.readKey(deviceKey)?.committedBytes).toBe(saved.committedBytes);
  expect(commands).not.toContain("abort_machine_log_export");

  controller.export.resume();
  await Bun.sleep(0);

  expect(controller.export.error()).toEqual({ key: "logs.exportHistoryChanged" });
  expect(checkpoints.readKey(deviceKey)).toBeNull();
  expect(commands.filter(command => command === "abort_machine_log_export")).toHaveLength(1);
});

test("canceling a pause during the OPEN cleanup clears the file and checkpoint", async () => {
  const { controller, checkpoints } = await createController();
  const opened = Promise.withResolvers<number>();
  const opening = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  responses.set("wireless_open_history_export", () => { opening.resolve(); return opened.promise; });
  responses.set("wireless_close_history_export", () => {
    opened.reject("日志导出读取已取消");
    return closed.promise;
  });

  const task = controller.export.start("csv");
  await opening.promise;
  controller.export.pause();
  await Bun.sleep(0);
  expect(checkpoints.readKey(deviceKey)?.status).toBe("paused");
  await controller.export.cancel();
  closed.resolve();
  await task;

  expect(controller.export.phase()).toBeNull();
  expect(controller.export.error()).toBeNull();
  expect(checkpoints.readKey(deviceKey)).toBeNull();
  expect(commands.filter(command => command === "abort_machine_log_export")).toHaveLength(1);
  expect(commands.filter(command => command === "wireless_close_history_export")).toHaveLength(1);
});
