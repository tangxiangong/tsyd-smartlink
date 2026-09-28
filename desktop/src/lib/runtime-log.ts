import { invoke, isTauri } from "@tauri-apps/api/core";

export type DiagnosticContext = { operationId?: string; sessionId?: string; connectionId?: string; requestId?: number; deviceId?: string; transport?: string };
export type RuntimeEvent = { level: "DEBUG" | "INFO" | "WARN" | "ERROR"; event: string; context: DiagnosticContext; fields: Record<string, unknown> };
export type DiagnosticHealth = { available: boolean; writeFailures: number; droppedEvents: number; pendingEvents: number; lastError: string | null; debugEnabled: boolean };

export function errorDetails(error: unknown, depth = 0): Record<string, unknown> {
  if (depth > 3) return { message: "Error cause depth exceeded" };
  if (error instanceof Error) return { name: error.name, message: error.message.slice(0, 1024), stack: error.stack?.slice(0, 4096), ...(error.cause === undefined ? {} : { cause: errorDetails(error.cause, depth + 1) }) };
  // Never stringify arbitrary rejection objects: they may contain request credentials.
  if (typeof error === "object" && error !== null) {
    const value = error as Record<string, unknown>;
    return Object.fromEntries(["name", "message", "code", "field", "retryable"].filter(key => ["string", "number", "boolean"].includes(typeof value[key])).map(key => [key, value[key]]));
  }
  return { message: String(error).slice(0, 4096) };
}

/** Bounded retry preserves early WebView errors while the Rust logger starts. */
export class RuntimeLogBridge {
  private pending: RuntimeEvent[] = [];
  private draining: Promise<void> | undefined;
  dropped = 0;
  unavailable = false;
  constructor(private readonly send: (event: RuntimeEvent) => Promise<unknown>, private readonly retry: () => void) {}
  push(event: RuntimeEvent) {
    if (this.pending.length >= 128) { this.dropped++; return; }
    // A permanently invalid/oversized IPC event must not block every later log.
    try {
      if (new TextEncoder().encode(JSON.stringify(event.fields)).length > 24_000) {
        event = { ...event, fields: {
          truncated: true,
          ...(typeof event.fields.message === "string" ? { message: event.fields.message.slice(0, 1024) } : {}),
          ...(typeof event.fields.stack === "string" ? { stack: event.fields.stack.slice(0, 2048) } : {}),
        } };
      }
    } catch { event = { ...event, fields: { serializationFailed: true } }; }
    this.pending.push(event);
    void this.flush();
  }
  flush(): Promise<void> {
    return this.draining ??= this.drain().finally(() => {
      this.draining = undefined;
      if (this.pending.length && !this.unavailable) void this.flush();
    });
  }
  private async drain(): Promise<void> {
    try {
      while (this.pending.length) {
        await this.send(this.pending[0]!);
        this.pending.shift();
      }
      if (this.dropped) {
        const count = this.dropped;
        await this.send({ level: "WARN", event: "ui.logger.dropped", context: {}, fields: { count } });
        this.dropped -= count;
      }
      this.unavailable = false;
    } catch {
      this.unavailable = true;
      this.retry();
    }
  }
}
let retryTimer: ReturnType<typeof setTimeout> | undefined;
const bridge = new RuntimeLogBridge(event => invoke("record_runtime_diagnostic", { request: event }), () => {
  retryTimer ??= setTimeout(() => { retryTimer = undefined; void bridge.flush(); }, 1000);
});
export function logRuntime(event: string, fields: Record<string, unknown> = {}, context: DiagnosticContext = {}, level: RuntimeEvent["level"] = "INFO") {
  if (isTauri()) bridge.push({ event: `ui.${event}`, fields, context, level });
}
export function logError(event: string, error: unknown, context: DiagnosticContext = {}) { logRuntime(event, errorDetails(error), context, "ERROR"); }
export function frontendLogUnavailable() { return bridge.unavailable; }
export async function flushRuntimeLogs() { await bridge.flush(); if (bridge.unavailable) throw new Error("Diagnostic bridge unavailable"); if (isTauri()) await invoke("flush_diagnostics"); }

const recordedErrors = new WeakSet<object>();
export function wasRecorded(error: unknown): boolean {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error)) {
    if (recordedErrors.has(error)) return true;
    seen.add(error);
    error = error.cause;
  }
  return false;
}

const connections = new Map<string, string>();

export function commandContext(command: string, args?: Record<string, unknown>): DiagnosticContext {
  const request = (args?.request ?? args ?? {}) as Record<string, unknown>;
  const transport = command.startsWith("ble_") ? "bluetooth" : command.startsWith("serial_") ? "serial" : command.startsWith("wifi_") ? "wifi" : undefined;
  const identity = request.peripheralId ?? request.endpoint ?? request.deviceId ?? request.id ?? request.portName;
  const endpoint = typeof request.host === "string" && typeof request.port === "number" ? `${request.host}:${request.port}` : undefined;
  const deviceId = typeof identity === "string" ? identity : endpoint;
  return { operationId: crypto.randomUUID(), requestId: typeof request.requestId === "number" ? request.requestId : undefined, deviceId, transport, connectionId: /^(ble|wifi|serial)_connect/.test(command) ? crypto.randomUUID() : connections.get(`${transport}:${deviceId}`), sessionId: deviceId && transport ? `${transport === "bluetooth" ? "ble" : transport}:${deviceId}` : undefined };
}

// Used by commands whose Rust handlers participate in diagnostic_log::operation.
export async function diagnosticInvoke<T>(command: string, args?: Record<string, unknown>, suppliedContext?: DiagnosticContext): Promise<T> {
  const context = { ...commandContext(command, args), ...suppliedContext };
  try {
    const result = await invoke<T>(command, { ...args, diagnosticContext: context });
    if (/^(ble|wifi|serial)_connect/.test(command) && context.connectionId && result && typeof result === "object") {
      const connected = result as Record<string, unknown>;
      const id = connected.peripheralId ?? connected.endpoint ?? connected.id ?? context.deviceId;
      if (typeof id === "string") connections.set(`${context.transport}:${id}`, context.connectionId);
    }
    if (/^(ble|wifi|serial)_disconnect$/.test(command)) connections.delete(`${context.transport}:${context.deviceId}`);
    return result;
  }
  catch (error) {
    // Rust operation failures have already been persisted with the same operation ID.
    // A JS/IPC exception occurs before that result and needs its own record.
    if (error instanceof Error) logError("ipc.failed", error, context);
    else logRuntime("command.rejected", { command }, context, "WARN");
    const wrapped = error instanceof Error ? error : new Error(typeof error === "string" ? error : String((error as { code?: unknown })?.code ?? "Command failed"), { cause: error });
    recordedErrors.add(wrapped);
    throw wrapped;
  }
}

export function installRuntimeErrorHandlers(target: Window = window) {
  const onError = (event: ErrorEvent) => logRuntime("uncaught_error", { ...errorDetails(event.error ?? event.message), filename: event.filename, line: event.lineno, column: event.colno }, {}, "ERROR");
  const onRejection = (event: PromiseRejectionEvent) => { if (!wasRecorded(event.reason)) logError("unhandled_rejection", event.reason); };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  logRuntime("started", { language: navigator.language });
  return () => { target.removeEventListener("error", onError); target.removeEventListener("unhandledrejection", onRejection); };
}
