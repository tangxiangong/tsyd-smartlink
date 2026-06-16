import { describe, expect, test } from "bun:test";
import { destroyChartRef } from "../src/lib/chart-lifecycle";

describe("destroyChartRef", () => {
  test("destroys the current chart and clears the ref", () => {
    let destroyCalls = 0;
    const chartRef = {
      current: {
        destroy() {
          destroyCalls += 1;
        },
      },
    };

    destroyChartRef(chartRef);

    expect(destroyCalls).toBe(1);
    expect(chartRef.current).toBeNull();
  });
});
