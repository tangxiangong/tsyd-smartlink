import type { InjectionChannel } from "../protocol/injection-protocol";

/** Remaining programmed volume relative to the installed syringe capacity. */
export function injectionVisualization(channel: InjectionChannel | undefined, online: boolean) {
  const live = channel?.live;
  const available = online && !!live?.connected;
  const installed = available && !!live?.installed;
  const running = installed && live?.state === 1 && live.rate != null && live.rate > 0;
  const pressure = available ? live?.pressure : null;
  const limit = available ? live?.pressureLimit : null;
  return {
    available, installed, running,
    // This is an illustration based on telemetry, not a physical plunger measurement.
    fillFraction: installed && live?.vtbi != null && live.syringeSize != null && live.syringeSize > 0
      ? Math.max(0, Math.min(1, live.vtbi / live.syringeSize)) : null,
    flowPeriod: running ? Math.max(0.5, Math.min(3, 12 / Math.sqrt(live.rate!))) : 3,
    pressurePercent: pressure != null && limit != null && limit > 0
      ? Math.max(0, Math.min(100, pressure / limit * 100)) : null,
  };
}
