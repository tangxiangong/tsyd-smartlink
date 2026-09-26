import { invoke } from "@tauri-apps/api/core";
import type { Locale } from "./i18n";
import type { MachineLog } from "./types";
import { rawErrorText, type UserFacingErrorContext } from "./user-facing-error";

export type ExportPhase =
  | "querying"
  | "streaming"
  | "preparing"
  | "writing"
  | "pausing"
  | "paused"
  | "interrupted"
  | "canceling"
  | "finishing"
  | "finished";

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

export type LogExportFormat = "csv" | "txt" | "xlsx";

export type LogExportContext = {
  deviceAlias: string;
  productNumber: string | null;
  advertisedName: string;
  profileId: number | null;
  transport: "bluetooth" | "wifi" | "serial" | null;
  address: string;
  firmware: string;
  protocolVersion: string;
};

const emptyLogExportContext: LogExportContext = {
  deviceAlias: "",
  productNumber: null,
  advertisedName: "",
  profileId: null,
  transport: null,
  address: "",
  firmware: "",
  protocolVersion: "",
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

export async function exportMachineLogs(
  path: string,
  logs: MachineLog[],
  locale: Locale,
  format: LogExportFormat,
  context: LogExportContext = emptyLogExportContext,
): Promise<ExportLogsResult> {
  return await invoke("export_machine_logs", {
    request: {
      path,
      logs,
      locale,
      format,
      context,
    }
  });
}

export async function startMachineLogExport(
  path: string,
  locale: Locale,
  format: LogExportFormat,
): Promise<number> {
  return await invoke<number>("start_machine_log_export", { request: { path, locale, format } });
}

export async function appendMachineLogExport(
  path: string,
  logs: MachineLog[],
  locale: Locale,
  format: LogExportFormat,
  context: LogExportContext = emptyLogExportContext,
): Promise<number> {
  return await invoke<number>("append_machine_log_export", {
    request: { path, logs, locale, format, context },
  });
}

export async function truncateMachineLogExport(
  path: string,
  format: LogExportFormat,
  committedBytes: number,
): Promise<void> {
  await invoke("truncate_machine_log_export", { request: { path, format, committedBytes } });
}

export async function finishMachineLogExport(
  path: string,
  recordCount: number,
  format: LogExportFormat,
): Promise<ExportLogsResult> {
  return await invoke<ExportLogsResult>("finish_machine_log_export", {
    request: { path, recordCount, format },
  });
}

export async function abortMachineLogExport(
  path: string,
  format: LogExportFormat,
): Promise<void> {
  await invoke("abort_machine_log_export", {
    request: { path, format },
  });
}
