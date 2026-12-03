import { describe, expect, test } from "bun:test";
import {
  clearLogExportCheckpoint,
  createLogExportReservations,
  estimateLogExportRemainingSeconds,
  exportResumeTransportHint,
  loadLogExportCheckpoint,
  loadStoredLogExportCheckpoint,
  logExportCheckpointStorageKey,
  logExportDeviceKey,
  saveLogExportCheckpoint,
  type LogExportCheckpoint,
  type LogExportCheckpointStorage,
} from "../src/lib/log-export-checkpoint";

class MemoryStorage implements LogExportCheckpointStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const context = {
  deviceAlias: "急救室",
  productNumber: "TS-3003E01234567",
  advertisedName: "TS-3003E",
  profileId: 1,
  transport: "wifi" as const,
  address: "192.168.1.25:18080",
  firmware: "1.0.0",
  protocolVersion: "1.0",
};

function checkpoint(): LogExportCheckpoint {
  return {
    version: 1,
    deviceKey: logExportDeviceKey(context),
    path: "/tmp/logs.xlsx",
    format: "xlsx",
    cursor: { dayIndex: 2, recordOffset: 15, dateYyyymmdd: 20260824, snapshotRecordCount: 80 },
    committedBytes: 4096,
    readComplete: false,
    scanned: 115,
    matched: 63,
    total: 420,
    activeElapsedMs: 23_000,
    filters: { startDate: "", endDate: "", level: "all" },
    locale: "zh-CN",
    context,
    status: "interrupted",
  };
}

describe("log export checkpoints", () => {
  test("only resumes device reads on a transport that supports the saved cursor", () => {
    const wireless = { ...checkpoint(), wirelessSnapshotToken: 37 };
    const serial = { ...checkpoint(), context: { ...context, transport: "serial" as const } };
    expect(exportResumeTransportHint(wireless, "serial")).toBe("logs.exportNeedsWireless");
    expect(exportResumeTransportHint(wireless, "bluetooth")).toBeNull();
    expect(exportResumeTransportHint(serial, "wifi")).toBe("logs.exportNeedsSerial");
    expect(exportResumeTransportHint(serial, "serial")).toBeNull();
    expect(exportResumeTransportHint({ ...wireless, readComplete: true }, "serial")).toBeNull();
  });

  test("uses the product number as the reconnect-stable device identity", () => {
    expect(logExportDeviceKey({ ...context, address: "10.0.0.8:18080" })).toBe(
      logExportDeviceKey(context),
    );
  });

  test("round-trips and clears a resumable cursor", () => {
    const storage = new MemoryStorage();
    const value = checkpoint();

    saveLogExportCheckpoint(value, storage);
    expect(loadLogExportCheckpoint(value.deviceKey, storage)).toEqual(value);

    clearLogExportCheckpoint(value.deviceKey, storage);
    expect(loadLogExportCheckpoint(value.deviceKey, storage)).toBeNull();
  });

  test("imports a saved cursor only under its original device key", () => {
    const value = checkpoint();
    const raw = JSON.stringify(value);
    expect(loadStoredLogExportCheckpoint(logExportCheckpointStorageKey(value.deviceKey), raw)).toEqual(value);
    expect(loadStoredLogExportCheckpoint(logExportCheckpointStorageKey("product:another"), raw)).toBeNull();
    expect(loadStoredLogExportCheckpoint("tsyd-smartlink.log-export.v1:%FF", raw)).toBeNull();
  });

  test("rejects malformed or cross-device checkpoints", () => {
    const storage = new MemoryStorage();
    const value = checkpoint();
    saveLogExportCheckpoint(value, storage);

    expect(loadLogExportCheckpoint("product:another", storage)).toBeNull();
    const { committedBytes: _committedBytes, ...legacyCheckpoint } = value;
    storage.setItem(
      `tsyd-smartlink.log-export.v1:${encodeURIComponent(value.deviceKey)}`,
      JSON.stringify(legacyCheckpoint),
    );
    expect(loadLogExportCheckpoint(value.deviceKey, storage)).toBeNull();
    storage.setItem(`tsyd-smartlink.log-export.v1:${encodeURIComponent(value.deviceKey)}`, "{bad");
    expect(loadLogExportCheckpoint(value.deviceKey, storage)).toBeNull();
  });

  test("estimates remaining time from active transfer time only", () => {
    expect(estimateLogExportRemainingSeconds(100, 400, 20_000)).toBe(60);
    expect(estimateLogExportRemainingSeconds(0, 400, 20_000)).toBeNull();
    expect(estimateLogExportRemainingSeconds(100, 0, 20_000)).toBeNull();
    expect(estimateLogExportRemainingSeconds(400, 400, 20_000)).toBe(0);
  });
});

test("serial history checkpoints survive reconnect without storing a PIN", () => {
  const storage=new MemoryStorage();
  const value=checkpoint();
  value.context={...context,transport:"serial",profileId:2,productNumber:"TS-1003AH20267890",address:"session-1"};
  value.deviceKey=logExportDeviceKey(value.context);
  saveLogExportCheckpoint(value,storage);
  expect(logExportDeviceKey({...value.context,address:"session-2"})).toBe(value.deviceKey);
  expect(loadLogExportCheckpoint(value.deviceKey,storage)).toEqual(value);
  expect(JSON.stringify(value)).not.toContain("pairingPin");
});


test("rejects an export checkpoint that used the removed keyword filter", () => {
  const storage = new MemoryStorage();
  const value = checkpoint();
  storage.setItem(`tsyd-smartlink.log-export.v1:${encodeURIComponent(value.deviceKey)}`, JSON.stringify({
    ...value, filters: { ...value.filters, query: "old search" },
  }));
  expect(loadLogExportCheckpoint(value.deviceKey, storage)).toBeNull();
});

test("injection exports resume only checkpoints recorded in screen order", () => {
  const storage = new MemoryStorage();
  const value = checkpoint();
  value.context = { ...context, profileId: 3 };
  const key = `tsyd-smartlink.log-export.v1:${encodeURIComponent(value.deviceKey)}`;
  storage.setItem(key, JSON.stringify(value));
  expect(loadLogExportCheckpoint(value.deviceKey, storage)).toBeNull();

  saveLogExportCheckpoint(value, storage);
  expect(loadLogExportCheckpoint(value.deviceKey, storage)).toEqual({
    ...value, recordOrder: "newest-first",
  });
});

test("reserves one export per device and protects both workbook paths", async () => {
  const value = checkpoint();
  const reserve = createLogExportReservations(() => [], async path => path.toLowerCase());
  const owner = reserve(value.deviceKey);
  expect(() => reserve(value.deviceKey)).toThrow();
  await owner.claimPath(value.path, value.format);

  const competitor = reserve("product:another");
  await expect(competitor.claimPath(value.path.toUpperCase(), "csv")).rejects.toThrow();
  await expect(competitor.claimPath(`${value.path}.rows.tsv.tmp`, "txt")).rejects.toThrow();

  owner.release();
  await competitor.claimPath(value.path, "csv");
  competitor.release();
});

test("checks paused paths again after resolving aliases during a concurrent handoff", async () => {
  const value = checkpoint();
  const offline = { ...value, deviceKey: "product:offline", path: "/tmp/offline.csv", format: "csv" as const };
  const saved = [offline];
  let beginLookup = () => {};
  let endLookup = () => {};
  const lookupStarted = new Promise<void>(resolve => { beginLookup = resolve; });
  const lookupMayFinish = new Promise<void>(resolve => { endLookup = resolve; });
  let delay = false;
  const reserve = createLogExportReservations(() => saved, async path => {
    if (delay && path === offline.path) {
      beginLookup();
      await lookupMayFinish;
    }
    return path.toLowerCase();
  });
  const owner = reserve(value.deviceKey);
  await owner.claimPath(value.path, value.format);

  delay = true;
  const competitor = reserve("product:another");
  const conflict = competitor.claimPath(value.path.toUpperCase(), "csv");
  await lookupStarted;
  saved.push({ ...value, status: "paused", format: "csv" });
  owner.release();
  endLookup();

  await expect(conflict).rejects.toThrow();
  competitor.release();
});
