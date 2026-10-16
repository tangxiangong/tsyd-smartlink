import assert from "node:assert/strict";
import test from "node:test";
import { formatUsageDay, formatUsageDuration } from "../miniprogram/services/usage-time";

test("usage durations keep unbounded hours and unknown values", () => {
  assert.equal(formatUsageDuration(90061),"25:01:01");
  assert.equal(formatUsageDuration(0),"00:00:00");
  for (const value of [null,undefined,-1,NaN,1.5]) assert.equal(formatUsageDuration(value),"--:--:--");
});
test("usage dates follow the device calendar, independent of client timezone", () => {
  assert.equal(formatUsageDay(0),"1970.01.01");
  assert.equal(formatUsageDay(20000),"2024.10.04");
});
