const defaultMinimumTickSpacing = 76;

export function selectChartTickIndexes(
  pointCount: number,
  width: number,
  minimumTickSpacing = defaultMinimumTickSpacing,
): number[] {
  if (pointCount <= 0) return [];
  if (pointCount === 1) return [0];

  const tickCapacity = Math.max(2, Math.floor(width / minimumTickSpacing));
  const step = Math.max(1, Math.ceil((pointCount - 1) / (tickCapacity - 1)));
  const indexes: number[] = [];

  for (let index = 0; index < pointCount - 1; index += step) indexes.push(index);
  indexes.push(pointCount - 1);
  return indexes;
}
