import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import {
  LogTextExporter,
  LogXlsxExporter,
  type BinaryFileWriter,
} from "../miniprogram/services/log-xlsx-export";
import type { MachineLog } from "../miniprogram/services/types";

class MemoryWriter implements BinaryFileWriter {
  private readonly files = new Map<string, Uint8Array[]>();
  private latestPath = "";

  async write(filePath: string, bytes: Uint8Array): Promise<void> {
    this.files.set(filePath, [bytes.slice()]);
    this.latestPath = filePath;
  }

  async append(filePath: string, bytes: Uint8Array): Promise<void> {
    const chunks = this.files.get(filePath) ?? [];
    chunks.push(bytes.slice());
    this.files.set(filePath, chunks);
    this.latestPath = filePath;
  }

  async read(filePath: string): Promise<Uint8Array> {
    if (!this.files.has(filePath)) throw new Error("missing file");
    return this.bytes(filePath);
  }

  async remove(filePath: string): Promise<void> {
    this.files.delete(filePath);
  }

  bytes(filePath = this.latestPath): Uint8Array {
    const chunks = this.files.get(filePath) ?? [];
    const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const output = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
    }
    return output;
  }
}

const sample: MachineLog = {
  id: "stored-20260824-1",
  date: "2026-08-24",
  time: "10:20:30",
  level: "WARN",
  module: "电池管理",
  event: "低电量",
  summary: "电量 < 20% & 需要检查",
  integrity: "已校验",
  source: "stored",
  history: {
    dateYyyymmdd: 20260824,
    recordIndex: 12,
    timestampSec: 37_230,
  },
  deviceEvent: {
    code: 0x0301,
    arg0: 24,
    arg1: 0,
  },
};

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

test("SheetJS creates a readable XLSX workbook with the complete log fields", async () => {
  const writer = new MemoryWriter();
  const exporter = new LogXlsxExporter("memory.xlsx", context, writer);
  await exporter.start();
  await exporter.appendLogs([sample]);
  await exporter.finish();

  const bytes = writer.bytes();
  const workbook = XLSX.read(bytes, { type: "array" });
  const worksheet = workbook.Sheets["设备日志"];
  assert.ok(worksheet);
  const rows = XLSX.utils.sheet_to_json<string[]>(worksheet, { header: 1 });
  assert.equal(rows[0]?.length, 24);
  assert.equal(rows[1]?.length, 24);
  assert.equal(rows[1]?.[0], "急救室");
  assert.equal(rows[1]?.[8], "设备历史");
  assert.equal(rows[1]?.[10], "20260824");
  assert.equal(rows[1]?.[18], "0x0301");
  assert.equal(rows[1]?.[20], "24");
  assert.equal(rows[1]?.[22], "电量 < 20% & 需要检查");
});

test("CSV and TXT exporters stream the same readable fields", async () => {
  for (const format of ["csv", "txt"] as const) {
    const writer = new MemoryWriter();
    const exporter = new LogTextExporter(`memory.${format}`, format, context, writer);
    await exporter.start();
    await exporter.appendLogs([sample]);
    await exporter.finish();
    const text = new TextDecoder().decode(writer.bytes());
    assert.ok(text.startsWith(format === "csv" ? "\"设备别名\"" : "设备别名"));
    assert.ok(text.includes("警告"));
    assert.ok(text.includes("电池管理"));
    assert.ok(text.includes("电量 < 20% & 需要检查"));
    assert.ok(text.includes("0x0301"));
    assert.ok(text.includes("20260824"));
    if (format === "csv") assert.ok(text.includes("\"电池管理\""));
    else assert.ok(text.includes("\t电池管理\t"));
  }
});

test("Papa Parse neutralizes spreadsheet formulas in CSV fields", async () => {
  const writer = new MemoryWriter();
  const exporter = new LogTextExporter("memory.csv", "csv", context, writer);
  await exporter.start();
  await exporter.appendLogs([{
    ...sample,
    summary: "=HYPERLINK(\"https://invalid.example\")",
  }]);
  await exporter.finish();

  const text = new TextDecoder().decode(writer.bytes());
  assert.ok(text.includes("\"'=HYPERLINK(\"\"https://invalid.example\"\")\""));
});

test("XLSX resumes from its persisted row sidecar", async () => {
  const writer = new MemoryWriter();
  const first = new LogXlsxExporter("resume.xlsx", context, writer);
  await first.start();
  await first.appendLogs([sample]);
  const committedBytes = first.committedBytes;

  const resumed = new LogXlsxExporter("resume.xlsx", context, writer);
  await resumed.resume(committedBytes, false);
  await resumed.appendLogs([{ ...sample, id: "stored-20260824-2" }]);
  await resumed.finish();

  const workbook = XLSX.read(writer.bytes("resume.xlsx"), { type: "array" });
  const rows = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets["设备日志"], { header: 1 });
  assert.equal(rows.length, 3);
  assert.equal(rows[1]?.[9], "stored-20260824-1");
  assert.equal(rows[2]?.[9], "stored-20260824-2");
});

test("CSV resumes by appending without rewriting its header", async () => {
  const writer = new MemoryWriter();
  const first = new LogTextExporter("resume.csv", "csv", context, writer);
  await first.start();
  await first.appendLogs([sample]);
  const committedBytes = first.committedBytes;

  const resumed = new LogTextExporter("resume.csv", "csv", context, writer);
  await resumed.resume(committedBytes, false);
  await resumed.appendLogs([{ ...sample, id: "stored-20260824-2" }]);
  await resumed.finish();

  const text = new TextDecoder().decode(writer.bytes("resume.csv"));
  assert.equal(text.match(/设备别名/g)?.length, 1);
  assert.ok(text.includes("stored-20260824-1"));
  assert.ok(text.includes("stored-20260824-2"));
});

test("resume truncates a batch that was written but not checkpointed", async () => {
  const writer = new MemoryWriter();
  const first = new LogTextExporter("atomic.csv", "csv", context, writer);
  await first.start();
  await first.appendLogs([sample]);
  const committedBytes = first.committedBytes;
  await first.appendLogs([{ ...sample, id: "uncommitted" }]);

  const resumed = new LogTextExporter("atomic.csv", "csv", context, writer);
  await resumed.resume(committedBytes, false);
  await resumed.appendLogs([{ ...sample, id: "committed-after-resume" }]);
  await resumed.finish();

  const text = new TextDecoder().decode(writer.bytes("atomic.csv"));
  assert.ok(!text.includes("uncommitted"));
  assert.ok(text.includes("committed-after-resume"));
});

test("XLSX resume recognizes a package finished before checkpoint cleanup", async () => {
  const writer = new MemoryWriter();
  const first = new LogXlsxExporter("finished.xlsx", context, writer);
  await first.start();
  await first.appendLogs([sample]);
  const committedBytes = first.committedBytes;
  await first.finish();

  const resumed = new LogXlsxExporter("finished.xlsx", context, writer);
  await resumed.resume(committedBytes, true);
  assert.equal(await resumed.finish(), "finished.xlsx");

  const workbook = XLSX.read(writer.bytes("finished.xlsx"), { type: "array" });
  const rows = XLSX.utils.sheet_to_json<string[]>(workbook.Sheets["设备日志"], { header: 1 });
  assert.equal(rows.length, 2);
});
