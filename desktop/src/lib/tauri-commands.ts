import { invoke } from "@tauri-apps/api/core";
import type { Locale } from "./i18n";
import type { MachineLog } from "./types";
import { rawErrorText, type UserFacingErrorContext } from "./user-facing-error";

export type ExportPhase = "querying" | "streaming" | "preparing" | "writing" | "finished";

export type ExportProgress = {
  phase: ExportPhase;
  written: number;
  total: number;
  percent: number;
  path: string;
  matched?: number;
};

export type ExportLogsResult = {
  path: string;
  recordCount: number;
};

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

export async function recordUiErrorDiagnosticEvent(
  context: UserFacingErrorContext,
  error: unknown,
): Promise<void> {
  try {
    await invoke("record_ui_error_diagnostic_event", {
      request: { context, rawError: rawErrorText(error) },
    });
  } catch {
    console.warn("Unable to record UI error diagnostics");
  }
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

export async function startMachineLogExport(path: string, locale: Locale): Promise<void> {
  await invoke("start_machine_log_export", { request: { path, locale } });
}

export async function appendMachineLogExport(
  path: string,
  logs: MachineLog[],
  locale: Locale,
): Promise<number> {
  return await invoke<number>("append_machine_log_export", {
    request: { path, logs, locale },
  });
}

export async function finishMachineLogExport(
  path: string,
  recordCount: number,
): Promise<ExportLogsResult> {
  return await invoke<ExportLogsResult>("finish_machine_log_export", {
    request: { path, recordCount },
  });
}
