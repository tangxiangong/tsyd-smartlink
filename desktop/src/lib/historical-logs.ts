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
  const code = log.code.toString(16).toUpperCase().padStart(4, "0");
  return {
    id: `stored-${log.dateYyyymmdd}-${log.recordIndex}`,
    date,
    time,
    level: log.level,
    module: log.module,
    event: log.eventName,
    summary: log.summary,
    rawText: `${date} ${time} ${log.module} ${log.eventName} ${log.summary} code=0x${code}`,
    integrity: "已校验",
  };
}
