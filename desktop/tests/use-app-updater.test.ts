import { describe, expect, test } from "bun:test";
import { shouldOpenUpdateDialog } from "../src/lib/use-app-updater";

describe("shouldOpenUpdateDialog", () => {
  test("keeps a manually opened dialog visible when a background check finishes", () => {
    expect(shouldOpenUpdateDialog(true, false, false)).toBe(true);
  });

  test("keeps background checks silent when there is no update", () => {
    expect(shouldOpenUpdateDialog(false, false, false)).toBe(false);
  });

  test("opens for manual checks and available updates", () => {
    expect(shouldOpenUpdateDialog(false, true, false)).toBe(true);
    expect(shouldOpenUpdateDialog(false, false, true)).toBe(true);
  });
});
