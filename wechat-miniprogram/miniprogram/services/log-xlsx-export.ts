import { CPR_MODEL_NAME, CPR_PROFILE_ID, injectionPumpModelName, infusionPumpModelName } from "./device-identification";
import Papa from "papaparse";
import { decodeUtf8, encodeUtf8 } from "../protocol/utf8";
import type { MachineLog } from "./types";

export interface BinaryFileWriter {
  write: (filePath: string, bytes: Uint8Array) => Promise<void>;
  append: (filePath: string, bytes: Uint8Array) => Promise<void>;
  read: (filePath: string) => Promise<Uint8Array>;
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
  readonly committedBytes: number;
  start: () => Promise<void>;
  resume: (committedBytes: number, readComplete: boolean) => Promise<void>;
  appendLogs: (logs: readonly MachineLog[]) => Promise<void>;
  finish: () => Promise<string>;
  abort: () => Promise<void>;
}

const HEADERS = [
  "设备别名", "产品编号", "广播名称", "Profile ID", "连接方式", "连接地址",
  "固件版本", "协议版本", "记录来源", "记录 ID", "设备日期", "记录序号",
  "设备时间戳（秒）", "日期", "时间", "级别", "模块 ID", "模块", "事件码",
  "事件", "参数 0", "参数 1", "说明", "校验状态",
];

/** SheetJS owns the XLSX workbook and package encoding. */
export class LogXlsxExporter implements StreamingLogExporter {
  private started = false;
  private finished = false;
  private byteLength = 0;
  private finishedArtifactExists = false;

  constructor(
    readonly filePath: string,
    private readonly context: LogExportContext,
    private readonly writer: BinaryFileWriter = wechatBinaryFileWriter(),
  ) {}

  private get rowsFilePath(): string {
    return `${this.filePath}.rows.jsonl.tmp`;
  }

  get committedBytes(): number {
    return this.byteLength;
  }

  async start(): Promise<void> {
    if (this.started) throw new Error("日志工作簿已经开始写入");
    this.started = true;
    await this.writer.write(this.filePath, new Uint8Array());
    await this.writer.write(this.rowsFilePath, new Uint8Array());
    this.byteLength = 0;
  }

  async resume(committedBytes: number, readComplete: boolean): Promise<void> {
    if (this.started || this.finished) throw new Error("日志工作簿无法继续写入");
    try {
      const rows = await this.writer.read(this.rowsFilePath);
      if (rows.length < committedBytes) throw new Error("日志工作簿短于已确认断点");
      if (rows.length > committedBytes) {
        await this.writer.write(this.rowsFilePath, rows.slice(0, committedBytes));
      }
    } catch (error) {
      if (!readComplete) throw error;
      const output = await this.writer.read(this.filePath);
      if (!isXlsxPackage(output)) throw error;
      this.finishedArtifactExists = true;
    }
    this.byteLength = committedBytes;
    this.started = true;
  }

  async appendLogs(logs: readonly MachineLog[]): Promise<void> {
    if (!this.started || this.finished) throw new Error("日志工作簿当前不可写入");
    if (logs.length === 0) return;
    const rows = logs.map((log) => JSON.stringify(logCells(log, this.context))).join("\n");
    const bytes = encodeUtf8(`${rows}\n`);
    await this.writer.append(this.rowsFilePath, bytes);
    this.byteLength += bytes.length;
  }

  async finish(): Promise<string> {
    if (!this.started || this.finished) throw new Error("日志工作簿无法完成写入");
    if (this.finishedArtifactExists) {
      this.finished = true;
      return this.filePath;
    }
    const storedRows = decodeUtf8(await this.writer.read(this.rowsFilePath));
    const rows = storedRows
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    const { utils, write } = await import("xlsx");
    const worksheet = utils.aoa_to_sheet([HEADERS, ...rows], { dense: true });
    worksheet["!cols"] = [
      { wch: 18 }, { wch: 20 }, { wch: 20 }, { wch: 10 }, { wch: 12 }, { wch: 22 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 30 }, { wch: 12 }, { wch: 12 },
      { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 10 }, { wch: 16 },
      { wch: 12 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 48 }, { wch: 12 },
    ];
    const workbook = utils.book_new();
    utils.book_append_sheet(workbook, worksheet, "设备日志");
    const output = write(workbook, {
      bookType: "xlsx",
      type: "array",
      compression: true,
    }) as ArrayBuffer;
    await this.writer.write(this.filePath, new Uint8Array(output));
    await this.writer.remove(this.rowsFilePath).catch(() => undefined);
    this.finished = true;
    return this.filePath;
  }

  async abort(): Promise<void> {
    await this.writer.remove(this.filePath).catch(() => undefined);
    await this.writer.remove(this.rowsFilePath).catch(() => undefined);
  }
}

/** Papa Parse owns CSV quoting; TXT remains a readable tab-separated stream. */
export class LogTextExporter implements StreamingLogExporter {
  private started = false;
  private finished = false;
  private byteLength = 0;

  constructor(
    readonly filePath: string,
    private readonly format: Exclude<LogExportFormat, "xlsx">,
    private readonly context: LogExportContext,
    private readonly writer: BinaryFileWriter = wechatBinaryFileWriter(),
  ) {}

  get committedBytes(): number {
    return this.byteLength;
  }

  async start(): Promise<void> {
    if (this.started) throw new Error("日志文本导出已经开始");
    this.started = true;
    const header = this.format === "csv"
      ? `\uFEFF${Papa.unparse([HEADERS], csvOptions())}\r\n`
      : `\uFEFF${HEADERS.join("\t")}\r\n`;
    const bytes = encodeUtf8(header);
    await this.writer.write(this.filePath, bytes);
    this.byteLength = bytes.length;
  }

  async resume(committedBytes: number, _readComplete: boolean): Promise<void> {
    if (this.started || this.finished) throw new Error("日志文本导出无法继续写入");
    const bytes = await this.writer.read(this.filePath);
    if (bytes.length < committedBytes) throw new Error("日志文本文件短于已确认断点");
    if (bytes.length > committedBytes) {
      await this.writer.write(this.filePath, bytes.slice(0, committedBytes));
    }
    this.byteLength = committedBytes;
    this.started = true;
  }

  async appendLogs(logs: readonly MachineLog[]): Promise<void> {
    if (!this.started || this.finished) throw new Error("日志文本导出当前不可写入");
    if (logs.length === 0) return;
    const rows = logs.map((log) => logCells(log, this.context));
    const content = this.format === "csv"
      ? Papa.unparse(rows, csvOptions())
      : rows.map((row) => row.map(txtCell).join("\t")).join("\r\n");
    const bytes = encodeUtf8(`${content}\r\n`);
    await this.writer.append(this.filePath, bytes);
    this.byteLength += bytes.length;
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

export function logExportFilePath(context: Pick<LogExportContext, "productNumber" | "advertisedName" | "profileId">, format: LogExportFormat): string {
  const number = context.productNumber?.trim() || "未编号";
  const model = context.profileId === CPR_PROFILE_ID
    ? CPR_MODEL_NAME
    : injectionPumpModelName(number) ?? infusionPumpModelName(number)
      ?? injectionPumpModelName(context.advertisedName) ?? infusionPumpModelName(context.advertisedName)
      ?? (context.advertisedName.trim().toUpperCase().startsWith(CPR_MODEL_NAME) ? CPR_MODEL_NAME : "未知型号");
  const serial = number.toUpperCase().startsWith(model.toUpperCase())
    ? number.slice(model.length).replace(/^[-_\s]+/, "") || "未编号"
    : number;
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const name = `${model}_${serial}_${timestamp}.${format}`.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-");
  return `${wx.env.USER_DATA_PATH}/${name}`;
}

export function wechatBinaryFileWriter(): BinaryFileWriter {
  const fileSystem = wx.getFileSystemManager();
  return {
    write: (filePath, bytes) => new Promise((resolve, reject) => {
      fileSystem.writeFile({
        filePath,
        data: exactArrayBuffer(bytes),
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
    read: (filePath) => new Promise((resolve, reject) => {
      fileSystem.readFile({
        filePath,
        success: ({ data }) => resolve(new Uint8Array(data as ArrayBuffer)),
        fail: reject,
      });
    }),
    remove: (filePath) => new Promise((resolve, reject) => {
      fileSystem.unlink({ filePath, success: () => resolve(), fail: reject });
    }),
  };
}

function isXlsxPackage(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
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
