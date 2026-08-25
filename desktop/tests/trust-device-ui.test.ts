import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("PIN pairing persists trust only after explicit consent", () => {
  const connectionPage = readFileSync(
    new URL("../src/lib/components/ConnectionPage.tsx", import.meta.url),
    "utf8",
  );
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

  expect(connectionPage).toContain("useState(false)");
  expect(connectionPage).toContain('type="checkbox"');
  expect(connectionPage).toContain("checked={rememberTrust}");
  expect(connectionPage).toContain('t("connection.trustDevice")');
  expect(connectionPage).toMatch(/onConnectWifiOnboarding\([\s\S]*rememberTrust/);
  expect(connectionPage).toMatch(/onConnectLanWifi\([\s\S]*rememberTrust/);
  expect(connectionPage).toMatch(/onConnectBluetooth\([\s\S]*rememberTrust/);
  expect(connectionPage).toContain("onConnectBluetooth(device, alias, undefined, true)");

  expect(app).toContain("control?.trustedWifi && control.rememberTrust");
  expect(app).toContain("trustedDeviceId: rememberTrust ? connected.peripheralId : null");
  expect(app).toMatch(/establishBleTelemetrySession\(\{[\s\S]*rememberTrust/);
});
