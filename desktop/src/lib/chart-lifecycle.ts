export type DestroyableChart = {
  destroy: () => void;
};

export type ChartRef<T extends DestroyableChart = DestroyableChart> = {
  current: T | null;
};

export function destroyChartRef<T extends DestroyableChart>(chartRef: ChartRef<T>) {
  chartRef.current?.destroy();
  chartRef.current = null;
}
