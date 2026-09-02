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

  const overviewPage = readFileSync(
    new URL("../src/lib/components/OverviewPage.tsx", import.meta.url),
    "utf8",
  );
  expect(overviewPage).toContain("setQuickConnectingId(device.peripheralId)");
  expect(overviewPage).toContain("window.requestAnimationFrame");
  expect(overviewPage).toContain('t("overview.connecting")');
  expect(overviewPage).toContain("loading loading-spinner loading-xs");
  expect(overviewPage).toContain("liquid-quick-connect-pending btn-primary");
  expect(overviewPage).toContain("aria-busy={isQuickConnecting}");
  expect(overviewPage).toMatch(/isQuickConnecting[\s\S]*t\("overview\.connecting"\)/);

  const appCss = readFileSync(
    new URL("../src/app.css", import.meta.url),
    "utf8",
  );
  expect(appCss).toContain(".btn.liquid-quick-connect-pending:disabled");
  expect(appCss).toMatch(/liquid-quick-connect-pending[\s\S]*opacity: 1/);

  expect(app).toContain("control?.trustedWifi && control.rememberTrust");
  expect(app).toContain("trustedDeviceId: rememberTrust ? connected.peripheralId : null");
  expect(app).toMatch(/establishBleTelemetrySession\(\{[\s\S]*rememberTrust/);
});

test("active scans remain visible while duplicate clicks are disabled", () => {
  const connectionPage = readFileSync(
    new URL("../src/lib/components/ConnectionPage.tsx", import.meta.url),
    "utf8",
  );
  const appCss = readFileSync(
    new URL("../src/app.css", import.meta.url),
    "utf8",
  );

  expect(connectionPage).toContain(
    'isScanningLan ? " liquid-scan-pending" : ""',
  );
  expect(connectionPage).toContain(
    'listIsRefreshing ? " liquid-scan-pending" : ""',
  );
  expect(connectionPage).toContain("aria-busy={isScanningLan}");
  expect(connectionPage).toContain("aria-busy={listIsRefreshing}");
  expect(connectionPage).toMatch(
    /onClick=\{\(\) =>\s+props\.connectionKind === "wifi" &&\s+wifiProvisionMethod === "softap"\s+\? void scanSoftAp\(\)\s+: props\.onRefresh\(\)/,
  );
  expect(connectionPage.match(/loading loading-spinner loading-xs/g)).toHaveLength(2);
  expect(appCss).toContain(".btn.liquid-scan-pending:disabled");
  expect(appCss).toMatch(/liquid-scan-pending[\s\S]*opacity: 1/);
});
