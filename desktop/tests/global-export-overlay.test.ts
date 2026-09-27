import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

describe("global log export overlay", () => {
  test("renders export tasks through the app-level portal host", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const logs = readFileSync("src/lib/components/LogsPage.tsx", "utf8");

    expect(app).toContain('id="global-export-overlays"');
    expect(logs).toContain('document.getElementById("global-export-overlays")');
    expect(logs).toContain("createPortal(");
    expect(logs).toContain("exportMinimized");
    expect(app).toContain("hasLogExportCheckpoint(session.profile)");
    expect(app).toContain('connectionState: "disconnected"');
    expect(app).toContain("sessions.filter((session) => session.connectionState !== \"disconnected\")");
  });
});


test("pairing portal inherits application material and control styles", () => {
  const source = readFileSync("src/lib/components/ConnectionPage.tsx", "utf8");
  expect(source).toContain('document.querySelector(".app-shell") ?? document.body');
});
