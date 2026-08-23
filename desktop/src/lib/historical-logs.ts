import type { HistoricalLogRecord, MachineLog } from "./types";

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function formatStoredDate(dateYyyymmdd: number) {
  if (dateYyyymmdd === 0) return "--";
  const raw = String(dateYyyymmdd).padStart(8, "0");
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

function formatStoredTime(dateYyyymmdd: number, timestampSec: number) {
  if (dateYyyymmdd === 0 || timestampSec === 0) return "--";
  const date = new Date(timestampSec * 1000);
  if (Number.isNaN(date.getTime())) return "--";
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function historicalLogToMachineLog(log: HistoricalLogRecord): MachineLog {
  const date = formatStoredDate(log.dateYyyymmdd);
  const time = formatStoredTime(log.dateYyyymmdd, log.timestampSec);
  return {
    id: `stored-${log.dateYyyymmdd}-${log.recordIndex}`,
    date,
    time,
    level: log.level,
    module: log.module,
    event: log.eventName,
    summary: log.summary,
    integrity: "已校验",
    source: "stored",
    history: {
      dateYyyymmdd: log.dateYyyymmdd,
      recordIndex: log.recordIndex,
      timestampSec: log.timestampSec,
    },
    deviceEvent: {
      code: log.code,
      arg0: log.arg0,
      arg1: log.arg1,
    },
  };
}

/** 按用户当前看到的本地化字段匹配关键词，避免英文界面仍用中文后端文案筛选。 */
export function machineLogMatchesKeyword(log: MachineLog, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [log.date, log.time, log.level, log.module, log.event, log.summary, log.integrity]
    .join(" ")
    .toLowerCase()
    .includes(normalized);
}
