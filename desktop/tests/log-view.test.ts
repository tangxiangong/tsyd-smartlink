import { describe, expect, test } from "bun:test";
import { takeRecentLogs } from "../src/lib/log-view";

describe("takeRecentLogs", () => {
  test("shows the latest 50 records by default without reordering them", () => {
    const logs = Array.from({ length: 65 }, (_, index) => `log-${index}`);

    expect(takeRecentLogs(logs)).toEqual(logs.slice(0, 50));
  });
});
