import { describe, expect, test } from "bun:test";
import { injectionVisualization } from "../src/lib/injection-visualization";
import { emptyInjectionState } from "../src/lib/injection-protocol";

function activeChannel() {
  const channel = emptyInjectionState().channels[0]!;
  channel.live = {
    connected: true,
    installed: true,
    activated: true,
    mode: 0,
    state: 1,
    special: 0,
    alarm: 0,
    rate: 100,
    vtbi: 40,
    infused: 10,
    remaining: 1800,
    pressure: 50,
    pressureLimit: 100,
    syringeSize: 50,
    doseUnit: null,
    concentrationUnit: null,
  };
  return channel;
}

describe("injection monitor activity", () => {
  test("unknown syringe size never displays the configured default brand", () => {
    const channel = activeChannel();
    channel.brand = "Default brand";
    for (const state of [1, 2]) {
      channel.live = { ...channel.live!, state, syringeSize: null };
      expect(injectionVisualization(channel, true).syringeLabel).toBe("unknown");
      channel.live.syringeSize = 50;
      expect(injectionVisualization(channel, true).syringeLabel).toBe("Default brand · 50 mL");
      channel.live.syringeSize = null;
      expect(injectionVisualization(channel, true).syringeLabel).toBe("unknown");
    }
    channel.live!.state = 0;
    expect(injectionVisualization(channel, true).syringeLabel).toBe("--");
    expect(injectionVisualization(channel, false).syringeLabel).toBe("--");
  });

  test("only running and paused channels expose treatment parameters", () => {
    const channel = activeChannel();
    for (const state of [0, 1, 2]) {
      const current = { ...channel, live: { ...channel.live!, state } };
      const metrics = injectionVisualization(current, true);
      expect(metrics.available).toBe(true);
      expect(metrics.showData).toBe(state !== 0);
      expect(metrics.fillFraction).toBe(state === 0 ? null : 0.8);
      expect(metrics.pressurePercent).toBe(state === 0 ? null : 50);
      expect(injectionVisualization(current, false).showData).toBe(false);
      expect(injectionVisualization({ ...current, live: { ...current.live, connected: false } }, true).showData).toBe(false);
    }
  });

  test("animates only a connected, installed, running syringe with a positive rate", () => {
    const channel = activeChannel();
    expect(injectionVisualization(channel, true).running).toBe(true);
    expect(injectionVisualization(channel, false).running).toBe(false);
    expect(injectionVisualization(undefined, true).available).toBe(false);
    for (const patch of [{ state: 0 }, { state: 2 }, { rate: 0 }, { rate: null }, { connected: false }, { installed: false }]) {
      expect(injectionVisualization({ ...channel, live: { ...channel.live!, ...patch } }, true).running).toBe(false);
    }
  });

  test("liquid and plunger proportions follow telemetry without cycling", () => {
    const channel = activeChannel();
    expect(injectionVisualization(channel, true).fillFraction).toBe(0.8);
    expect(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 15, infused: 35 },
    }, true).fillFraction).toBe(0.3);
    expect(injectionVisualization({
      ...channel,
      live: { ...channel.live!, vtbi: 0, infused: 50 },
    }, true).fillFraction).toBe(0);
    expect(injectionVisualization(channel, false).fillFraction).toBeNull();
  });

  test("unknown pressure stays unknown and the gauge stays within bounds", () => {
    const channel = activeChannel();
    expect(injectionVisualization(channel, false).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: null } }, true).pressurePercent).toBeNull();
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressure: 120 } }, true).pressurePercent).toBe(100);
    expect(injectionVisualization({ ...channel, live: { ...channel.live!, pressureLimit: 0 } }, true).pressurePercent).toBeNull();
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../src/lib/i18n-react";
import { InjectionPumpView, injectionPumpDeviceModule } from "../src/lib/device-modules/injection-pump";
import { reduceInjection, type InjectionState } from "../src/lib/injection-protocol";
import type { DeviceProfile } from "../src/lib/device-kernel/types";

const monitorProfile: DeviceProfile = {
  sessionId: "ble:injection-render", transport: "bluetooth", address: "injection-render",
  trustedDeviceId: null, alias: "微量注射泵", advertisedName: "TS-1002CH",
  profileId: 3, protocolVersion: "1.0", firmware: "1.0", productNumber: "TS-1002CH",
};
function renderMonitor(state: InjectionState, connected = true) {
  return renderToStaticMarkup(createElement(I18nProvider, { children: createElement(InjectionPumpView, {
    profile: monitorProfile, state, connectionState: connected ? "connected" : "disconnected",
    onDisconnect: () => {}, disconnecting: false,
  }) }));
}

test("unconnected channels have no card and the first live connection immediately reveals the correct channel", () => {
  let state = emptyInjectionState();
  expect(renderMonitor(state)).not.toContain('class="injection-channel"');
  state = reduceInjection(state, { kind: "live", channel: 1, generation: 1, live: activeChannel().live! });
  let markup = renderMonitor(state);
  expect(markup.match(/class="injection-channel"/g)).toHaveLength(1);
  expect(markup).toContain("通道 B");
  expect(markup).not.toContain("通道 A");
  expect(markup).not.toContain("通道 C");
  state = reduceInjection(state, { kind: "live", channel: 1, generation: 1, live: { ...state.channels[1]!.live!, connected: false, alarm: 14 } });
  expect(renderMonitor(state)).not.toContain('class="injection-channel"');
  expect(injectionPumpDeviceModule.alarms!(state, "zh-CN").currentAlarms).toHaveLength(0);
  state = reduceInjection(state, { kind: "live", channel: 1, generation: 1, live: activeChannel().live! });
  expect(renderMonitor(state)).toContain("通道 B");
  expect(renderMonitor(state, false)).not.toContain('class="injection-channel"');
});

test("standby retains parameter labels with placeholders while running and paused show values", () => {
  for (const runState of [0, 1, 2]) {
    const state = reduceInjection(emptyInjectionState(), {
      kind: "live", channel: 0, generation: 1,
      live: { ...activeChannel().live!, state: runState, alarm: 14 },
    });
    const markup = renderMonitor(state);
    expect(markup).toContain("通道 A");
    expect(markup).toContain("注射速度");
    expect(markup).toContain("预置量");
    expect(markup).toContain("剩余时间");
    expect(markup).toContain("注射器");
    expect(markup.includes("<strong>100<em>mL/h</em></strong>")).toBe(runState !== 0);
    if (runState === 0) {
      expect(markup).toContain("<strong>--<em>mL/h</em></strong>");
      expect(markup).toContain("<strong>--</strong>");
    }
    expect(markup).not.toContain("alert-error");
  }
});
