import { invoke } from "@tauri-apps/api/core";
import type { Locale } from "./i18n";
import type { MachineLog } from "./types";

export type ExportPhase = "preparing" | "writing" | "finished";

export type ExportProgress = {
  phase: ExportPhase;
  written: number;
  total: number;
  percent: number;
  path: string;
};

export type ExportLogsResult = {
  path: string;
  recordCount: number;
};

export type ExportDiagnosticLogsResult = {
  path: string;
  fileCount: number;
};

export async function exportDiagnosticLogs(path: string): Promise<ExportDiagnosticLogsResult> {
  return await invoke("export_diagnostic_logs", { request: { path } });
}

export async function recordTelemetryDiagnosticEvent(request: {
  endpoint: string;
  attempt: number;
  maxAttempts: number;
  outcome: "started" | "succeeded" | "failed";
  rawError?: string;
}): Promise<void> {
  await invoke("record_telemetry_diagnostic_event", { request });
}

export async function recordWifiSampleDiagnosticEvent(request: {
  sessionId: string;
  stage: "received" | "stale-cleared";
  routed?: boolean;
  spo2Percent: number | null;
  pulseRateBpm: number | null;
}): Promise<void> {
  await invoke("record_wifi_sample_diagnostic_event", { request });
}

export async function exportMachineLogs(path: string, logs: MachineLog[], locale: Locale): Promise<ExportLogsResult> {
  return await invoke("export_machine_logs", {
    request: {
      path,
      logs,
      locale,
    }
  });
}
