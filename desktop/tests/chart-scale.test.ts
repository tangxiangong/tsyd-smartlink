import { describe, expect, test } from "bun:test";
import { selectChartTickIndexes } from "../src/lib/chart-scale";

describe("selectChartTickIndexes", () => {
  test("keeps every label when there is enough horizontal space", () => {
    expect(selectChartTickIndexes(5, 500)).toEqual([0, 1, 2, 3, 4]);
  });

  test("thins labels as the chart gets narrower and preserves both ends", () => {
    const wide = selectChartTickIndexes(60, 1200);
    const narrow = selectChartTickIndexes(60, 420);

    expect(narrow.length).toBeLessThan(wide.length);
    expect(narrow[0]).toBe(0);
    expect(narrow.at(-1)).toBe(59);
  });
});
