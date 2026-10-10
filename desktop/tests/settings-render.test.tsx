import { expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../src/lib/i18n-react";
import DesktopSettings from "../src/lib/components/DesktopSettings";
import DeviceTabRail from "../src/lib/components/DeviceTabRail";
import { defaultNotificationSettings } from "../src/lib/notification-settings";

const noop = () => {};

test("settings is a main-area page with inline cards and no dialog or backdrop", () => {
  const markup = renderToStaticMarkup(<I18nProvider>
    <DesktopSettings active onOpen={noop} sessions={[]} themeMode="system" onThemeChange={noop}
      notificationSettings={defaultNotificationSettings()} notificationSaveFailed={false} onNotificationChange={noop} />
  </I18nProvider>);
  expect(markup).not.toContain("<dialog");
  expect(markup).not.toContain("modal-backdrop");
  expect(markup).not.toContain("modal-box");
  expect(markup).toContain('id="settings-title"');
  expect(markup).toContain("settings-about-card");
  expect(markup).toContain("settings-update-card");
  expect(markup).toContain("删除缓存");
  expect(markup).toContain("4006-373-006");
});

test("inactive settings keeps its services mounted without rendering page content", () => {
  const markup = renderToStaticMarkup(<I18nProvider>
    <DesktopSettings active={false} onOpen={noop} sessions={[]} themeMode="system" onThemeChange={noop}
      notificationSettings={defaultNotificationSettings()} notificationSaveFailed={false} onNotificationChange={noop} />
  </I18nProvider>);
  expect(markup).toBe("");
});

test("sidebar marks settings as the current page and uses an external SVG", () => {
  const markup = renderToStaticMarkup(<I18nProvider>
    <DeviceTabRail sessions={[]} activePage="settings" activeSessionId={null} onOpenHome={noop} onSelectSession={noop} onOpenSettings={noop} />
  </I18nProvider>);
  expect(markup).toContain("device-sidebar-footer");
  expect(markup).toMatch(/aria-label="设置"[^>]*aria-current="page"/);
  expect(markup).not.toContain('aria-haspopup="dialog"');
  expect(markup).toContain("/icons/settings.svg");
  expect(markup).not.toContain("<svg");
});
