import Papa from "papaparse";
import * as XLSX from "xlsx";
import type { MachineLog } from "./types";

export interface BinaryFileWriter {
  reset: (filePath: string) => Promise<void>;
  append: (filePath: string, bytes: Uint8Array) => Promise<void>;
  remove: (filePath: string) => Promise<void>;
}

export type LogExportFormat = "csv" | "txt" | "xlsx";

export interface LogExportContext {
  deviceAlias: string;
  productNumber: string | null;
  advertisedName: string;
  profileId: number | null;
  transport: "bluetooth" | "wifi" | null;
  address: string;
  firmware: string;
  protocolVersion: string;
}

export interface StreamingLogExporter {
  readonly filePath: string;
  start: () => Promise<void>;
  appendLogs: (logs: readonly MachineLog[]) => Promise<void>;
  finish: () => Promise<string>;
  abort: () => Promise<void>;
}

const encoder = new TextEncoder();
const HEADERS = [
  "设备别名", "产品编号", "广播名称", "Profile ID", "连接方式", "连接地址",
  "固件版本", "协议版本", "记录来源", "记录 ID", "设备日期", "记录序号",
  "设备时间戳（秒）", "日期", "时间", "级别", "模块 ID", "模块", "事件码",
  "事件", "参数 0", "参数 1", "说明", "校验状态",
];

/** SheetJS owns the XLSX workbook and package encoding. */
export class LogXlsxExporter implements StreamingLogExporter {
  private readonly rows: string[][] = [HEADERS];
  private started = false;
  private finished = false;

  constructor(
    readonly filePath: string,
    private readonly context: LogExportContext,
    private readonly writer: BinaryFileWriter = wechatBinaryFileWriter(),
  ) {}

  async start(): Promise<void> {
    if (this.started) throw new Error("日志工作簿已经开始写入");
    this.started = true;
    await this.writer.reset(this.filePath);
  }

  async appendLogs(logs: readonly MachineLog[]): Promise<void> {
    if (!this.started || this.finished) throw new Error("日志工作簿当前不可写入");
    this.rows.push(...logs.map((log) => logCells(log, this.context)));
  }

  async finish(): Promise<string> {
    if (!this.started || this.finished) throw new Error("日志工作簿无法完成写入");
    const worksheet = XLSX.utils.aoa_to_sheet(this.rows, { dense: true });
    worksheet["!cols"] = [
      { wch: 18 }, { wch: 20 }, { wch: 20 }, { wch: 10 }, { wch: 12 }, { wch: 22 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 30 }, { wch: 12 }, { wch: 12 },
      { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 16 },
      { wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 48 }, { wch: 12 },
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "设备日志");
    const output = XLSX.write(workbook, {
      bookType: "xlsx",
      type: "array",
      compression: true,
    }) as ArrayBuffer;
    await this.writer.reset(this.filePath);
    await this.writer.append(this.filePath, new Uint8Array(output));
    this.finished = true;
    return this.filePath;
  }

  async abort(): Promise<void> {
    await this.writer.remove(this.filePath).catch(() => undefined);
  }
}

/** Papa Parse owns CSV quoting; TXT remains a readable tab-separated stream. */
export class LogTextExporter implements StreamingLogExporter {
  private started = false;
  private finished = false;

  constructor(
    readonly filePath: string,
    private readonly format: Exclude<LogExportFormat, "xlsx">,
    private readonly context: LogExportContext,
    private readonly writer: BinaryFileWriter = wechatBinaryFileWriter(),
  ) {}

  async start(): Promise<void> {
    if (this.started) throw new Error("日志文本导出已经开始");
    this.started = true;
    await this.writer.reset(this.filePath);
    const header = this.format === "csv"
      ? `\uFEFF${Papa.unparse([HEADERS], csvOptions())}\r\n`
      : `\uFEFF${HEADERS.join("\t")}\r\n`;
    await this.writer.append(this.filePath, encoder.encode(header));
  }

  async appendLogs(logs: readonly MachineLog[]): Promise<void> {
    if (!this.started || this.finished) throw new Error("日志文本导出当前不可写入");
    if (logs.length === 0) return;
    const rows = logs.map((log) => logCells(log, this.context));
    const content = this.format === "csv"
      ? Papa.unparse(rows, csvOptions())
      : rows.map((row) => row.map(txtCell).join("\t")).join("\r\n");
    await this.writer.append(this.filePath, encoder.encode(`${content}\r\n`));
  }

  async finish(): Promise<string> {
    if (!this.started || this.finished) throw new Error("日志文本导出无法完成");
    this.finished = true;
    return this.filePath;
  }

  async abort(): Promise<void> {
    await this.writer.remove(this.filePath).catch(() => undefined);
  }
}

export function logExportFilePath(alias: string, format: LogExportFormat): string {
  const safeAlias = alias.trim().replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "device";
  return `${wx.env.USER_DATA_PATH}/TSYD-SmartLink-${safeAlias}-日志.${format}`;
}

export function wechatBinaryFileWriter(): BinaryFileWriter {
  const fileSystem = wx.getFileSystemManager();
  return {
    reset: (filePath) => new Promise((resolve, reject) => {
      fileSystem.writeFile({
        filePath,
        data: new ArrayBuffer(0),
        success: () => resolve(),
        fail: reject,
      });
    }),
    append: (filePath, bytes) => new Promise((resolve, reject) => {
      fileSystem.appendFile({
        filePath,
        data: exactArrayBuffer(bytes),
        success: () => resolve(),
        fail: reject,
      });
    }),
    remove: (filePath) => new Promise((resolve, reject) => {
      fileSystem.unlink({ filePath, success: () => resolve(), fail: reject });
    }),
  };
}

function logCells(log: MachineLog, context: LogExportContext): string[] {
  const level = ({ INFO: "信息", WARN: "警告", ERROR: "故障", DEBUG: "调试" } as const)[log.level];
  const source = log.source === "stored"
    ? "设备历史"
    : log.source === "realtime"
      ? "实时事件"
      : "";
  const transport = context.transport === "bluetooth"
    ? "蓝牙"
    : context.transport === "wifi"
      ? "Wi-Fi"
      : "";
  const eventCode = log.deviceEvent?.code;
  return [
    context.deviceAlias,
    context.productNumber ?? "",
    context.advertisedName,
    context.profileId?.toString() ?? "",
    transport,
    context.address,
    context.firmware,
    context.protocolVersion,
    source,
    log.id,
    log.history?.dateYyyymmdd.toString() ?? "",
    log.history?.recordIndex.toString() ?? "",
    log.history?.timestampSec.toString() ?? "",
    log.date,
    log.time,
    level,
    eventCode === undefined ? "" : String(eventCode >> 8),
    log.module,
    eventCode === undefined ? "" : `0x${eventCode.toString(16).toUpperCase().padStart(4, "0")}`,
    log.event,
    log.deviceEvent?.arg0.toString() ?? "",
    log.deviceEvent?.arg1.toString() ?? "",
    log.summary,
    log.integrity,
  ];
}

function csvOptions(): Papa.UnparseConfig {
  return {
    delimiter: ",",
    newline: "\r\n",
    quotes: true,
    escapeFormulae: true,
  };
}

function txtCell(value: string): string {
  return value.replace(/[\t\r\n]/g, " ");
}

function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
