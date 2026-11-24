import { diagnosticInvoke, type DiagnosticContext } from "./runtime-log";
import { errorDetails, wasRecorded, logRuntime } from "./runtime-log";
import type { Locale } from "./i18n";
import type { MachineLog } from "./types";
import { type UserFacingErrorContext } from "./user-facing-error";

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

export type LogExportFileOwnership = {
  stream: string;
  workbook: string | null;
  workbookToken: string | null;
};

type ExportStartResult = {
  committedBytes: number;
  fileOwnership: LogExportFileOwnership;
};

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
  logRuntime("telemetry.retry", { attempt: request.attempt, maxAttempts: request.maxAttempts, outcome: request.outcome }, { deviceId: request.endpoint, transport: "wifi" }, request.outcome === "failed" ? "WARN" : "INFO");
}

export async function recordWifiSampleDiagnosticEvent(request: {
  sessionId: string;
  stage: "received" | "stale-cleared";
  routed?: boolean;
  spo2Percent: number | null;
  pulseRateBpm: number | null;
}): Promise<void> {
  logRuntime("telemetry.sample", { stage: request.stage, routed: request.routed }, { sessionId: request.sessionId, transport: "wifi" }, request.routed === false ? "WARN" : request.stage === "stale-cleared" ? "INFO" : "DEBUG");
}

export async function recordUiErrorDiagnosticEvent(
  context: UserFacingErrorContext,
  error: unknown,
): Promise<void> {
  if (!wasRecorded(error)) logRuntime("operation.error", { context, ...errorDetails(error) }, {}, "ERROR");
}

export async function exportMachineLogs(
  path: string,
  logs: MachineLog[],
  locale: Locale,
  format: LogExportFormat,
  context: LogExportContext = emptyLogExportContext,
  diagnosticContext?: DiagnosticContext,
): Promise<ExportLogsResult> {
  return await diagnosticInvoke("export_machine_logs", {
    request: {
      path,
      logs,
      locale,
      format,
      context,
    }
  }, diagnosticContext);
}

export async function startMachineLogExport(
  path: string,
  locale: Locale,
  format: LogExportFormat,
  diagnosticContext?: DiagnosticContext,
): Promise<ExportStartResult> {
  return await diagnosticInvoke<ExportStartResult>("start_machine_log_export", { request: { path, locale, format } }, diagnosticContext);
}

export async function appendMachineLogExport(
  path: string,
  logs: MachineLog[],
  locale: Locale,
  format: LogExportFormat,
  fileOwnership: LogExportFileOwnership,
  context: LogExportContext = emptyLogExportContext,
  diagnosticContext?: DiagnosticContext,
): Promise<number> {
  return await diagnosticInvoke<number>("append_machine_log_export", {
    request: { path, logs, locale, format, context, fileOwnership },
  }, diagnosticContext);
}

export async function truncateMachineLogExport(
  path: string,
  format: LogExportFormat,
  committedBytes: number,
  fileOwnership: LogExportFileOwnership,
  diagnosticContext?: DiagnosticContext,
): Promise<void> {
  await diagnosticInvoke("truncate_machine_log_export", { request: { path, format, committedBytes, fileOwnership } }, diagnosticContext);
}

export async function finishMachineLogExport(
  path: string,
  recordCount: number,
  format: LogExportFormat,
  fileOwnership: LogExportFileOwnership,
  diagnosticContext?: DiagnosticContext,
): Promise<ExportLogsResult> {
  return await diagnosticInvoke<ExportLogsResult>("finish_machine_log_export", {
    request: { path, recordCount, format, fileOwnership },
  }, diagnosticContext);
}

export async function abortMachineLogExport(
  path: string,
  format: LogExportFormat,
  fileOwnership: LogExportFileOwnership,
  diagnosticContext?: DiagnosticContext,
): Promise<void> {
  await diagnosticInvoke("abort_machine_log_export", {
    request: { path, format, fileOwnership },
  }, diagnosticContext);
}
