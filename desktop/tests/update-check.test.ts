import { describe, expect, test } from "bun:test";
import { compareVersions } from "../src/lib/update-check";

describe("compareVersions", () => {
  test("compares semantic release versions", () => {
    expect(compareVersions("0.2.0", "0.1.9")).toBe(1);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.2.0", "1.10.0")).toBe(-1);
  });
});
