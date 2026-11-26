import { describe, expect, test } from "bun:test";
import { isBleConnectionTerminalState, shouldApplyBleScanResult } from "../src/lib/types";

describe("isBleConnectionTerminalState", () => {
  test("treats only a physical disconnect as a telemetry-ending state", () => {
    expect(isBleConnectionTerminalState("disconnected")).toBe(true);
    expect(isBleConnectionTerminalState("error")).toBe(false);
    expect(isBleConnectionTerminalState("closing")).toBe(false);
  });

  test("keeps active connection transitions non-terminal", () => {
    expect(isBleConnectionTerminalState("connecting")).toBe(false);
    expect(isBleConnectionTerminalState("connected")).toBe(false);
  });
});

describe("shouldApplyBleScanResult", () => {
  test("accepts the latest bluetooth scan result", () => {
    expect(shouldApplyBleScanResult("bluetooth", 3, 3)).toBe(true);
  });

  test("ignores stale requests and non-bluetooth tabs", () => {
    expect(shouldApplyBleScanResult("bluetooth", 2, 3)).toBe(false);
    expect(shouldApplyBleScanResult("wifi", 3, 3)).toBe(false);
  });
});
