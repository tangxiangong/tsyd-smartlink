import { expect, mock, test } from "bun:test";
import React, { type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../src/lib/i18n-react";
import { cprDeviceModule } from "../src/lib/device-modules/cpr";
import { infusionPumpDeviceModule } from "../src/lib/device-modules/infusion-pump";
import { injectionPumpDeviceModule } from "../src/lib/device-modules/injection-pump";
import type { DeviceProfile } from "../src/lib/device-kernel";
import DateField from "../src/lib/components/DateField";
import DevicePage from "../src/lib/components/DevicePage";
import DeviceTabRail from "../src/lib/components/DeviceTabRail";
import DesktopDialog from "../src/lib/components/DesktopDialog";
import { translate } from "../src/lib/i18n";

const noop = () => {};
const profile: DeviceProfile = {
  sessionId: "a11y-test", transport: "bluetooth", address: "test", trustedDeviceId: null,
  alias: "测试设备", advertisedName: "TS-3003E", protocolVersion: "1", profileId: 1,
  firmware: "1", productNumber: null,
};
const render = (children: ReactNode) => renderToStaticMarkup(<I18nProvider>{children}</I18nProvider>);

test("all device modules expose unique tabs and labelled panels across multiple sessions", () => {
  const markup = render(<>{[cprDeviceModule, infusionPumpDeviceModule, injectionPumpDeviceModule].flatMap((module, index) =>
    [0, 1].map((instance) => <module.View key={`${index}-${instance}`} profile={{ ...profile, sessionId: `${index}-${instance}`, profileId: index + 1 }}
      state={module.createInitialState().state} connectionState="disconnected" onDisconnect={noop} disconnecting={false} />),
  )}</>);
  const ids = [...markup.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  expect(new Set(ids).size).toBe(ids.length);
  const tabs = markup.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
  expect(tabs).toHaveLength(18);
  for (const tab of tabs) {
    const id = tab.match(/\bid="([^"]+)"/)![1];
    const panel = tab.match(/aria-controls="([^"]+)"/)![1];
    expect(markup).toContain(`id="${panel}" role="tabpanel" aria-labelledby="${id}"`);
  }
  expect(markup.match(/role="tabpanel"[^>]*hidden=""/g)).toHaveLength(12);
  expect(markup.match(/role="tabpanel"[^>]*tabindex="0"/g)).toHaveLength(6);
  for (const match of markup.matchAll(/aria-labelledby="([^"]+)"/g)) {
    expect(ids).toContain(match[1]);
  }
});

test("device page sections keep unique accessible labels across multiple instances", () => {
  const markup = render(<><DevicePage profile={profile} details={null} loading={false} error={null} onRefresh={noop} />
    <DevicePage profile={profile} details={null} loading={false} error={null} onRefresh={noop} /></>);
  const labels = [...markup.matchAll(/aria-labelledby="([^"]+)"/g)].map((match) => match[1]);
  expect(labels.length).toBeGreaterThanOrEqual(2);
  expect(new Set(labels).size).toBe(labels.length);
  for (const id of labels) expect(markup).toContain(`id="${id}"`);
});

test("date trigger exposes both field name and selected date", () => {
  const markup = render(<DateField label="开始日期" ariaLabel="筛选开始日期" value="2026-09-28" onChange={noop} />);
  expect(markup).toContain('aria-label="筛选开始日期: 2026-09-28"');
  expect(markup).toContain('aria-haspopup="dialog"');
});

test("collapsed sidebar exposes connection and fault state without relying on its color dot", () => {
  const markup = render(<DeviceTabRail collapsed sessions={[{
    profile, moduleId: cprDeviceModule.id, moduleState: null, connectionState: "connected",
    summary: { runState: "fault", batteryPercent: null, alarmCount: 1, lastSync: "--" },
  }]} activePage="device" activeSessionId={profile.sessionId} onOpenHome={noop} onSelectSession={noop} onOpenSettings={noop} />);
  expect(markup).toContain('aria-label="测试设备 · 已连接 · 故障"');
});

test("dialog has an accessible name without reading the DOM during render", () => {
  expect(render(<DesktopDialog label="配对设备" onDismiss={noop}><button>取消</button></DesktopDialog>))
    .toContain('aria-label="配对设备"');
});

function dialogCancelHandler(onDismiss: () => void, dismissDisabled = false) {
  let handler: React.ReactEventHandler<HTMLDialogElement> | undefined;
  function Capture() {
    const dialog = DesktopDialog({ label: "Test dialog", onDismiss, dismissDisabled, children: null });
    handler = dialog.props.onCancel;
    return dialog;
  }
  render(<Capture />);
  return handler!;
}

for (const dismissDisabled of [false, true]) {
  test(`nested dialog cancellation stays local when dismissDisabled=${dismissDisabled}`, () => {
    const parentDismiss = mock(noop);
    const childDismiss = mock(noop);
    const parent = dialogCancelHandler(parentDismiss);
    const child = dialogCancelHandler(childDismiss, dismissDisabled);
    const childTarget = {} as HTMLDialogElement;
    const parentTarget = {} as HTMLDialogElement;
    let stopped = false;
    const preventDefault = mock(noop);
    const event = {
      target: childTarget, currentTarget: childTarget, preventDefault,
      stopPropagation: () => { stopped = true; },
    } as unknown as React.SyntheticEvent<HTMLDialogElement>;

    child(event);
    if (!stopped) parent({ ...event, currentTarget: parentTarget });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(childDismiss).toHaveBeenCalledTimes(dismissDisabled ? 0 : 1);
    expect(parentDismiss).not.toHaveBeenCalled();
    // An unhandled cancel originating in a descendant must not dismiss the parent.
    parent({ ...event, currentTarget: parentTarget });
    expect(parentDismiss).not.toHaveBeenCalled();
  });
}

test("new accessible labels have English translations", () => {
  expect(translate("en", "connection.kind")).toBe("Connection method");
  expect(translate("en", "connection.provisionMethod")).toBe("Wi-Fi provisioning method");
  expect(translate("en", "trend.time")).toBe("Time");
  expect(translate("en", "trend.reading")).toBe("Actual value");
});
