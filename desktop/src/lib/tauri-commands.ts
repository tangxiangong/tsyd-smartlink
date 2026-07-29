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

export async function exportMachineLogs(path: string, logs: MachineLog[], locale: Locale): Promise<ExportLogsResult> {
  return await invoke("export_machine_logs", {
    request: {
      path,
      logs,
      locale,
    }
  });
}
