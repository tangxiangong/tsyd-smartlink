import type { BleStreamSampleEvent, BleTargetsEvent, TrendPoint } from "$lib/types";

type TelemetryTrendPointInput = {
  minute: string;
  sample: BleStreamSampleEvent;
  targets: BleTargetsEvent | null;
  previous?: TrendPoint;
};

export function buildTelemetryTrendPoint({
  minute,
  sample,
  targets,
  previous,
}: TelemetryTrendPointInput): TrendPoint {
  const targetDepth = targets === null ? (previous?.targetDepth ?? null) : targets.targetDepthMm;
  const targetRate = targets === null ? (previous?.targetRate ?? null) : targets.targetRateBpm;
  const targetTidalVolume =
    targets === null ? (previous?.targetTidalVolume ?? null) : targets.targetTidalVolumeMl;

  return {
    minute,
    depth: sample.depthMm,
    rate: sample.rateBpm,
    tidalVolume: sample.tidalVolumeMl,
    etco2: sample.etco2Mmhg,
    targetDepth,
    targetRate,
    targetTidalVolume,
    anomaly: sample.flags === 0 ? undefined : `标志 0x${sample.flags.toString(16).toUpperCase()}`,
  };
}
