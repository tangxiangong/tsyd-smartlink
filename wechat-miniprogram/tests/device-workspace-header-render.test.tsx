import assert from "node:assert/strict";
import { mock, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeviceSession } from "../miniprogram/services/types";

mock.module("@tarojs/components", () => ({
  Button: "button",
  Image: "img",
  Text: "span",
  View: "div",
}));

const { DeviceWorkspaceHeader } = await import(
  "../miniprogram/components/device-workspace-header/device-workspace-header"
);

const fakeSession = {
  profile: { alias: "TS-3003E" },
  status: { batteryPercent: 79, chargeState: null },
} as unknown as DeviceSession;

test("shared workspace header renders the logs tab with desktop device context", () => {
  const markup = renderToStaticMarkup(
    <DeviceWorkspaceHeader
      session={fakeSession}
      activeTab="logs"
      disconnecting={false}
      onSelectTab={() => undefined}
      onDisconnect={() => undefined}
    />,
  );

  assert.match(markup, />TS-3003E</);
  assert.match(markup, />79%</);
  assert.doesNotMatch(markup, /设备电量 79%/);
  assert.match(markup, /aria-label="日志" aria-selected="true"/);
  assert.match(markup, /aria-label="监护" aria-selected="false"/);
  assert.match(markup, /aria-label="设备" aria-selected="false"/);
  assert.match(markup, /aria-label="断开"/);
  assert.doesNotMatch(markup, />断开</);
  assert.match(markup, /workspace-disconnect-visual/);
  assert.doesNotMatch(markup, /workspace-inline-spinner/);
});

test("shared workspace header renders disconnect progress without changing tabs", () => {
  const markup = renderToStaticMarkup(
    <DeviceWorkspaceHeader
      session={fakeSession}
      activeTab="device"
      disconnecting
      onSelectTab={() => undefined}
      onDisconnect={() => undefined}
    />,
  );

  assert.match(markup, /workspace-inline-spinner/);
  assert.match(markup, /aria-label="正在断开"/);
  assert.doesNotMatch(markup, />正在断开…</);
  assert.match(markup, /aria-label="设备" aria-selected="true"/);
});
