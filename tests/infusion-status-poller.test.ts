import { describe, expect, test } from "bun:test";
import { InfusionStatusPoller } from "../src/lib/infusion-status-poller";
import type { DeviceProfile } from "../src/lib/device-kernel/types";
import { decodeInfusionFrame } from "../src/lib/infusion-protocol";
import { createInfusionPumpModuleState, reduceInfusionPumpState } from "../src/lib/device-modules/infusion-pump-state";

const profile: DeviceProfile = {
  sessionId: "wifi:192.0.2.1:18080", transport: "wifi", address: "192.0.2.1:18080",
  trustedDeviceId: null, alias: "pump", advertisedName: "TS-1003A", protocolVersion: "1.0",
  profileId: 2, firmware: "1.0.0", productNumber: null,
};
const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe("infusion status refresh", () => {
  test("refreshes battery and charging every five seconds from device voltage", async () => {
    let state = createInfusionPumpModuleState().state;
    let calls = 0;
    const poller = new InfusionStatusPoller(async () => {
      const voltageMv = calls++ === 0 ? 11_850 : 0xffff;
      const payload = decodeInfusionFrame({
        sessionId: profile.sessionId, profileId: 2, opcode: 4, seq: calls,
        payload: [0, 1, 0, 0, 0, 0, voltageMv & 0xff, voltageMv >> 8, 0, 0, calls === 1 ? 1 : 0],
      });
      state = reduceInfusionPumpState(state, { type: "infusion", payload: payload!, receivedAt: new Date() }).state;
    }, () => {});
    poller.register(profile, 0);
    poller.poll(4_999);
    expect(calls).toBe(0);
    poller.poll(5_000);
    await flush();
    expect((state as { telemetry: object }).telemetry).toMatchObject({ batteryPercent: 70, chargeState: "charging" });
    poller.poll(9_999);
    expect(calls).toBe(1);
    poller.poll(10_000);
    await flush();
    expect((state as { telemetry: object }).telemetry).toMatchObject({ batteryPercent: null, chargeState: "notCharging" });
  });

  test("does not overlap requests, and retries after a failure", async () => {
    let reject!: (error: Error) => void;
    let calls = 0;
    const errors: unknown[] = [];
    const poller = new InfusionStatusPoller(() => {
      calls++;
      return new Promise((_, fail) => { reject = fail; });
    }, (error) => { errors.push(error); });
    poller.register(profile, 0);
    poller.poll(5_000);
    poller.poll(10_000);
    expect(calls).toBe(1);
    reject(new Error("timeout"));
    await flush();
    expect(errors).toHaveLength(1);
    poller.poll(10_500);
    expect(calls).toBe(2);
    poller.remove(profile.sessionId);
    reject(new Error("closed"));
    await flush();
    expect(errors).toHaveLength(1);
    poller.poll(20_000);
    expect(calls).toBe(2);
  });

  test("only polls Profile 2 sessions on both transports and stops removed sessions", async () => {
    const seen: string[] = [];
    const poller = new InfusionStatusPoller(async (device) => { seen.push(device.sessionId); }, () => {});
    const ble = { ...profile, sessionId: "ble:pump", transport: "bluetooth" as const, address: "pump" };
    poller.register(profile, 0);
    poller.register(ble, 0);
    poller.register({ ...profile, sessionId: "wifi:mcc", profileId: 1 }, 0);
    poller.poll(5_000);
    await flush();
    expect(seen).toEqual([profile.sessionId, ble.sessionId]);
    poller.remove(profile.sessionId);
    poller.poll(10_000);
    await flush();
    expect(seen).toEqual([profile.sessionId, ble.sessionId, ble.sessionId]);
  });

  test("an old request finishing cannot clear a reconnected session's pending request", async () => {
    const releases: Array<() => void> = [];
    const poller = new InfusionStatusPoller(() => new Promise<void>((resolve) => { releases.push(resolve); }), () => {});
    poller.register(profile, 0);
    poller.poll(5_000);
    poller.remove(profile.sessionId);
    poller.register(profile, 5_000);
    poller.poll(10_000);
    releases[0]();
    await flush();
    poller.poll(15_000);
    expect(releases).toHaveLength(2);
    releases[1]();
    await flush();
  });
});

test("history-only serial sessions never request live telemetry", async () => {
  const seen: string[]=[];
  const poller=new InfusionStatusPoller(async device=>{seen.push(device.sessionId);},()=>{});
  for(const profileId of [2,3]) poller.register({...profile,profileId,transport:"serial",sessionId:`serial:${profileId}`},0);
  poller.poll(60000);await flush();expect(seen).toEqual([]);
});
