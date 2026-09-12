import type { InjectionChannel } from "../protocol/injection-protocol";

/** Relative delivery progress illustration; never a measured syringe fill level. */
export function injectionVisualization(channel: InjectionChannel | undefined, online: boolean) {
  const live = channel?.live;
  const available = online && !!live?.connected;
  const installed = available && !!live?.installed;
  const running = installed && live?.state === 1 && live.rate != null && live.rate > 0;
  const pressure = available ? live?.pressure : null;
  const limit = available ? live?.pressureLimit : null;
  return {
    available, installed, running,
    // These are visual proportions only. Keep all reported measurements unchanged.
    fillFraction: installed && live?.vtbi != null && live.vtbi > 0 && live.infused != null
      ? 1 - Math.max(0, Math.min(1, live.infused / live.vtbi)) : null,
    flowPeriod: running ? Math.max(0.5, Math.min(3, 12 / Math.sqrt(live.rate!))) : 3,
    pressurePercent: pressure != null && limit != null && limit > 0
      ? Math.max(0, Math.min(100, pressure / limit * 100)) : null,
  };
}
