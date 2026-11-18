// 3S Li-ion pack: nominal 11.1 V, 2200 mAh / 24.42 Wh.
// Product display estimate, not a measured OCV/SOC curve. Calibrate against
// the actual pack under load. Capacity alone does not determine voltage/SOC.
// 9.7 V is the pump's existing empty-battery threshold; full is 3 x 4.2 V.
const BATTERY_CURVE_MV = [
  [9_700, 0],
  [10_500, 5],
  [10_800, 10],
  [11_100, 20],
  [11_400, 40],
  [11_700, 60],
  [12_000, 80],
  [12_300, 90],
  [12_600, 100],
] as const;

export function estimateInfusionBatteryPercent(voltageMv: number): number | null {
  if (!Number.isInteger(voltageMv) || voltageMv <= 0 || voltageMv >= 0xffff) return null;
  if (voltageMv <= BATTERY_CURVE_MV[0][0]) return 0;
  for (let index = 1; index < BATTERY_CURVE_MV.length; index += 1) {
    const [upperMv, upperPercent] = BATTERY_CURVE_MV[index];
    if (voltageMv <= upperMv) {
      const [lowerMv, lowerPercent] = BATTERY_CURVE_MV[index - 1];
      return Math.round(lowerPercent
        + (voltageMv - lowerMv) * (upperPercent - lowerPercent) / (upperMv - lowerMv));
    }
  }
  return 100;
}
