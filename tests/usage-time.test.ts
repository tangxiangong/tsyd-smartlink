import { expect, test } from "bun:test";
import { formatUsageDay, formatUsageDuration } from "../src/lib/usage-time";

test("usage durations keep unbounded hours and unknown values", () => {
  expect(formatUsageDuration(90061)).toBe("25:01:01");
  expect(formatUsageDuration(0)).toBe("00:00:00");
  for (const value of [null,undefined,-1,NaN,1.5]) expect(formatUsageDuration(value)).toBe("--:--:--");
});
test("usage dates follow the device calendar, independent of client timezone", () => {
  expect(formatUsageDay(0)).toBe("1970.01.01");
  expect(formatUsageDay(20000)).toBe("2024.10.04");
});
