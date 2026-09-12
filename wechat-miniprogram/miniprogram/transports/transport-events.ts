import type { InjectionPatch } from "../protocol/injection-protocol";
import type { LogEvent, StatusEvent, StreamSampleEvent, TargetsEvent } from "../services/types";
import type { InfusionTelemetryPatch } from "../protocol/infusion-protocol";

export type TransportEvent =
  | { type: "injection"; sessionId: string; payload: InjectionPatch }
  | { type: "status"; payload: StatusEvent }
  | { type: "sample"; payload: StreamSampleEvent }
  | { type: "targets"; payload: TargetsEvent }
  | { type: "log"; payload: LogEvent }
  | { type: "infusion"; sessionId: string; payload: InfusionTelemetryPatch }
  | { type: "disconnected"; sessionId: string; message: string; reason?: string }
  | { type: "error"; sessionId: string | null; message: string; fatal?: boolean };

type Listener = (event: TransportEvent) => void;
const listeners = new Set<Listener>();

export function emitTransportEvent(event: TransportEvent): void {
  listeners.forEach((listener) => listener(event));
}

export function subscribeTransportEvents(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
