import { describe, expect, test } from "bun:test";
import { infusionPumpModelName } from "../src/lib/device-identification";
import {
  WifiOnboardingController,
  wifiOnboardingUsesSessionTimeout,
} from "../src/lib/wifi-onboarding-controller";
import type {
  MobileWifiOnboardingInput,
  WifiOnboardingCapabilities,
  WifiOnboardingClient,
  WifiOnboardingMethod,
  WifiOnboardingStartResult,
} from "../src/lib/wifi-onboarding-client";

function capabilities(
  generation: number,
  unavailable?: WifiOnboardingMethod,
): WifiOnboardingCapabilities {
  const method = (id: WifiOnboardingMethod) => ({
    available: id !== unavailable,
    reasonCode:
      id === unavailable
        ? id === "ble"
          ? ("bluetoothAdapterUnavailable" as const)
          : ("wifiAdapterUnavailable" as const)
        : null,
  });
  return {
    generation,
    bluetoothAdapterAvailable: unavailable !== "ble",
    wifiAdapterAvailable: unavailable !== "softap",
    currentWifiPasswordSaved: false,
    currentWifiSsid: "Clinic-2G",
    systemProvisioningProtocols: [],
    methods: {
      ble: method("ble"),
      softap: method("softap"),
    },
  };
}

test("only BLE has the global 120-second session timeout", () => {
  expect(wifiOnboardingUsesSessionTimeout("softap")).toBe(false);
  expect(wifiOnboardingUsesSessionTimeout("ble")).toBe(true);
});

function result(
  generation: number,
  method: WifiOnboardingMethod = "softap",
): WifiOnboardingStartResult {
  return {
    generation,
    method,
    endpoint: { host: "192.168.1.44", port: 18080 },
    deviceSessionId: method === "ble" ? null : 9,
    advertisedName: "TSYD Device",
    sourcePeripheralId: method === "ble" ? "ble-device" : null,
    networkRecovery: method === "softap" ? "restored" : "notRequired",
  };
}

function createClient(overrides: Partial<WifiOnboardingClient> = {}) {
  const calls = {
    capabilities: [] as number[],
    scans: [] as number[],
    starts: [] as number[],
    finalizes: [] as number[],
    restores: [] as number[],
    cancels: [] as number[],
  };
  const client: WifiOnboardingClient = {
    capabilities: async ({ generation }) => {
      calls.capabilities.push(generation);
      return capabilities(generation);
    },
    forgetSavedPassword: async () => {},
    scanSoftAp: async ({ generation }) => {
      calls.scans.push(generation);
      return [];
    },
    start: async (request) => {
      calls.starts.push(request.generation);
      return result(request.generation, request.method);
    },
    finalize: async ({ generation }) => {
      calls.finalizes.push(generation);
    },
    restoreNetwork: async ({ generation }) => {
      calls.restores.push(generation);
    },
    cancel: async ({ generation }) => {
      calls.cancels.push(generation);
    },
    ...overrides,
  };
  return { client, calls };
}

describe("WifiOnboardingController", () => {
  test("hands the BLE model name to WiFi regardless of the display alias", async () => {
    for (const model of ["TS-1003A", "TS-1003B", "TS-1003AH", "TS-1003BH", "TS-3003E"]) {
      for (const alias of ["输液泵", "Infusion Pump", "急救车 A", "TS-3003E", "TS-1003AH"]) {
        const device = {
          peripheralId: "ble-device",
          advertisedName: `${model}20260001`,
          alias,
        };
        const { client } = createClient({
          start: async (request) => {
            expect(request).toEqual({
              generation: 3,
              method: "ble",
              peripheralId: device.peripheralId,
              advertisedName: device.advertisedName,
            });
            if (request.method !== "ble") {
              throw new Error("expected BLE onboarding");
            }
            return {
              ...result(request.generation, "ble"),
              advertisedName: request.advertisedName,
            };
          },
        });
        const controller = new WifiOnboardingController(client);
        await controller.prepare();
        await controller.selectMethod("ble");
        let handedOffName: string | undefined;
        const connected = await controller.startBle(
          device,
          async () => "connected",
          async (_, handoff) => {
            handedOffName = handoff.advertisedName;
          },
        );

        expect(connected).toBe(true);
        expect(handedOffName).toBe(device.advertisedName);
        expect(infusionPumpModelName(handedOffName!) ? 2 : 1).toBe(
          model === "TS-3003E" ? 1 : 2,
        );
      }
    }
  });

  test("uses the host's current network on both provisioning methods", async () => {
    const requests: unknown[] = [];
    const { client } = createClient({
      start: async (request) => {
        requests.push(request);
        return result(request.generation, request.method);
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.start({
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    });
    await controller.selectMethod("ble");
    await controller.startBle(
      { peripheralId: "ble-device", advertisedName: "TS-3003E20260001" },
      async () => "connected",
    );

    expect(requests).toEqual([
      {
        generation: 1,
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      },
      {
        generation: 3,
        method: "ble",
        peripheralId: "ble-device",
        advertisedName: "TS-3003E20260001",
      },
    ]);
  });

  test("forwards mobile inputs and treats an unavailable system method as a failure", async () => {
    const inputs: Array<MobileWifiOnboardingInput | undefined> = [];
    const { client } = createClient({
      start: async (request, mobileInput) => {
        inputs.push(mobileInput);
        if (mobileInput?.kind === "system") {
          throw { code: "methodUnavailable", field: "method", retryable: false };
        }
        return result(request.generation, request.method);
      },
    });
    const controller = new WifiOnboardingController(client);
    const passwordInput: MobileWifiOnboardingInput = {
      kind: "password", expectedSsid: "Demo-2G", password: "test password",
    };
    const systemInput: MobileWifiOnboardingInput = { kind: "system", protocol: "dpp" };

    await controller.prepare();
    await controller.start({
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    }, undefined, passwordInput);
    await controller.selectMethod("ble");
    const connected = await controller.startBle(
      { peripheralId: "ble-device", advertisedName: "TS-3003E20260001" },
      async () => "connected",
      undefined,
      undefined,
      systemInput,
    );

    expect(connected).toBe(false);
    expect(controller.snapshot().error?.code).toBe("methodUnavailable");
    expect(inputs).toEqual([passwordInput, systemInput]);
  });

  test("reuses a saved password and requests fresh input after rejection", async () => {
    const inputs: Array<MobileWifiOnboardingInput | undefined> = [];
    const { client } = createClient({
      capabilities: async ({ generation }) => ({ ...capabilities(generation), currentWifiPasswordSaved: true }),
      start: async (_, input) => {
        inputs.push(input);
        throw { code: "wifiAuthenticationFailed", retryable: true };
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.start({ method: "softap", softApSsid: "TS-3003E12345678-SETUP", pairingPin: "345678" });
    expect(inputs).toEqual([{ kind: "savedPassword", expectedSsid: "Clinic-2G" }]);
    expect(controller.snapshot().capabilities?.currentWifiPasswordSaved).toBe(false);
  });

  test("marks the current network saved only after the keyring accepts the password", async () => {
    for (const wifiPasswordSaved of [false, true]) {
      const { client } = createClient({
        start: async request => ({ ...result(request.generation, request.method), wifiPasswordSaved }),
      });
      const controller = new WifiOnboardingController(client);
      await controller.prepare();
      await controller.start(
        { method: "softap", softApSsid: "TS-3003E12345678-SETUP", pairingPin: "345678" },
        undefined, { kind: "password", expectedSsid: "Clinic-2G", password: "test-only" },
      );
      expect(controller.snapshot().capabilities?.currentWifiPasswordSaved).toBe(wifiPasswordSaved);
    }
  });

  test("keeps generations monotonic across remounted controllers", async () => {
    const { client, calls } = createClient();
    let sharedGeneration = 100;
    const allocate = () => {
      sharedGeneration += 1;
      return sharedGeneration;
    };

    const first = new WifiOnboardingController(client, allocate);
    expect(await first.prepare()).toBe(true);
    expect(await first.cancel()).toBe(true);
    const second = new WifiOnboardingController(client, allocate);
    expect(await second.prepare()).toBe(true);

    expect(calls.capabilities).toEqual([101, 103]);
  });

  test("defaults to SoftAP and prepares a generation-scoped capability snapshot", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);

    expect(controller.snapshot()).toMatchObject({
      generation: 0,
      method: "softap",
      phase: "idle",
      error: null,
    });
    expect(await controller.prepare()).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      generation: 1,
      method: "softap",
      phase: "waitingForUserInput",
      error: null,
    });
    expect(calls.capabilities).toEqual([1]);
  });

  test("cancels the previous generation before switching methods and clears its error", async () => {
    const { client, calls } = createClient({
      start: async () => {
        throw {
          code: "wifiCredentialsRejected",
          field: "targetPassword",
          retryable: true,
        };
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.start({
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    });
    expect(controller.snapshot().error?.code).toBe("wifiCredentialsRejected");

    expect(await controller.selectMethod("ble")).toBe(true);
    expect(calls.cancels).toEqual([1]);
    expect(controller.snapshot()).toMatchObject({
      generation: 3,
      method: "ble",
      phase: "waitingForUserInput",
      error: null,
    });
  });

  test("ignores a stale completion while cancellation is in progress", async () => {
    let finishStart: ((value: WifiOnboardingStartResult) => void) | undefined;
    let finishCancel: (() => void) | undefined;
    const { client } = createClient({
      start: (request) =>
        new Promise((resolve) => {
          finishStart = resolve;
        }),
      cancel: () =>
        new Promise((resolve) => {
          finishCancel = resolve;
        }),
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const start = controller.start({
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    });
    const cancel = controller.cancel();

    finishStart?.(result(1));
    await start;
    expect(controller.snapshot().phase).toBe("cancelling");

    finishCancel?.();
    expect(await cancel).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      generation: 2,
      phase: "idle",
      error: null,
    });
  });

  test("ignores stale capability and scan results after a generation change", async () => {
    let finishScan: ((devices: never[]) => void) | undefined;
    const { client } = createClient({
      scanSoftAp: () =>
        new Promise((resolve) => {
          finishScan = resolve;
        }),
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const scan = controller.scanSoftAp();
    await controller.selectMethod("ble");
    finishScan?.([]);

    expect(await scan).toBeNull();
    expect(controller.snapshot()).toMatchObject({
      method: "ble",
      phase: "waitingForUserInput",
      isScanningSoftAp: false,
      softApDevices: [],
    });
  });

  test("keeps the existing BLE operation behind an adapter callback", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.selectMethod("ble");
    const observed: number[] = [];

    expect(
      await controller.startBle(
        {
          peripheralId: "ble-device",
          advertisedName: "TSYD Device",
        },
        async (generation) => {
          observed.push(generation);
          return "connected";
        },
      ),
    ).toBe(true);
    expect(observed).toEqual([3]);
    expect(calls.starts).toEqual([3]);
    expect(calls.finalizes).toEqual([3]);
    expect(controller.snapshot().phase).toBe("connected");
  });

  test("preserves the BLE pairing retry result from the existing callback API", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.selectMethod("ble");

    expect(
      await controller.startBle(
        {
          peripheralId: "ble-device",
          advertisedName: "TSYD Device",
        },
        async () => "pairing-required",
      ),
    ).toBe(false);
    expect(calls.starts).toEqual([]);
    expect(controller.snapshot()).toMatchObject({
      phase: "waitingForUserInput",
      error: null,
    });
  });

  test("rolls back a BLE connection that completes after cancellation", async () => {
    let finishConnect: ((result: "connected") => void) | undefined;
    const { client } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.selectMethod("ble");
    const rolledBack: string[] = [];

    const start = controller.startBle(
      {
        peripheralId: "ble-device",
        advertisedName: "TSYD Device",
      },
      () =>
        new Promise((resolve) => {
          finishConnect = resolve;
        }),
      undefined,
      async (peripheralId) => {
        rolledBack.push(peripheralId);
      },
    );
    const cancel = controller.cancel();
    finishConnect?.("connected");

    expect(await start).toBe(false);
    expect(rolledBack).toEqual(["ble-device"]);
    expect(await cancel).toBe(true);
  });

  test("connects telemetry only after onboarding returns the current generation", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const phases: string[] = [];
    controller.subscribe((state) => phases.push(state.phase));

    const onboarding = await controller.start(
      {
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      },
      async (endpoint) => {
        expect(endpoint).toEqual({ host: "192.168.1.44", port: 18080 });
      },
    );

    expect(onboarding).toEqual(result(1));
    expect(phases).toContain("provisioning");
    expect(phases).toContain("connectingTelemetry");
    expect(calls.finalizes).toEqual([1]);
    expect(controller.snapshot().phase).toBe("connected");
  });

  test("cleans a failed telemetry handoff and retries with a new generation", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();

    expect(
      await controller.start(
        {
          method: "softap",
          softApSsid: "TS-3003E12345678-SETUP",
          pairingPin: "345678",
        },
        async () => {
          throw { code: "deviceNetworkUnreachable", retryable: true };
        },
      ),
    ).toBeNull();
    expect(calls.cancels).toEqual([1]);
    expect(calls.finalizes).toEqual([]);
    expect(controller.snapshot()).toMatchObject({
      generation: 1,
      phase: "failed",
      error: { code: "deviceNetworkUnreachable" },
    });

    expect(await controller.retry()).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      generation: 2,
      phase: "waitingForUserInput",
    });
  });

  test("keeps a SoftAP endpoint while host network restoration needs a retry", async () => {
    const manualResult: WifiOnboardingStartResult = {
      ...result(1),
      networkRecovery: "manualRequired",
    };
    const order: string[] = [];
    const { client, calls } = createClient({
      start: async () => manualResult,
      restoreNetwork: async ({ generation }) => {
        calls.restores.push(generation);
        order.push("restore");
      },
      finalize: async ({ generation }) => {
        calls.finalizes.push(generation);
        order.push("finalize");
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();

    expect(
      await controller.start({
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      }),
    ).toEqual(manualResult);
    expect(controller.snapshot()).toMatchObject({
      phase: "waitingForNetworkRestore",
      pendingResult: manualResult,
    });
    expect(calls.finalizes).toEqual([]);

    expect(
      await controller.restoreNetwork(async (endpoint) => {
        order.push(`telemetry:${endpoint.host}`);
      }),
    ).toBe(true);
    expect(order).toEqual([
      "restore",
      "telemetry:192.168.1.44",
      "finalize",
    ]);
    expect(controller.snapshot()).toMatchObject({
      phase: "connected",
      pendingResult: null,
    });
  });

  test("restores the host network after an early onboarding failure before allowing retry", async () => {
    const { client, calls } = createClient({
      start: async () => {
        throw { code: "networkRestoreFailed", retryable: true };
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();

    expect(
      await controller.start({
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      }),
    ).toBeNull();
    expect(controller.snapshot()).toMatchObject({
      phase: "waitingForNetworkRestore",
      pendingResult: null,
      error: { code: "networkRestoreFailed" },
    });

    expect(await controller.restoreNetwork()).toBe(true);
    expect(calls.restores).toEqual([1]);
    expect(controller.snapshot().phase).toBe("failed");
    expect(await controller.retry()).toBe(true);
    expect(controller.snapshot().phase).toBe("waitingForUserInput");
  });

  test("invalidates the telemetry connector when cancellation starts", async () => {
    const { client } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    let releaseConnector: (() => void) | null = null;
    let cancelled: (() => boolean) | null = null;
    const start = controller.start(
      {
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      },
      async (_endpoint, _result, isCancelled) => {
        cancelled = isCancelled;
        await new Promise<void>((resolve) => {
          releaseConnector = resolve;
        });
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(cancelled?.()).toBe(false);

    const cancel = controller.cancel();
    expect(cancelled?.()).toBe(true);
    releaseConnector?.();
    expect(await cancel).toBe(true);
    expect(await start).toBeNull();
  });

  test("blocks unavailable methods with a structured recoverable error", async () => {
    const { client, calls } = createClient({
      capabilities: async ({ generation }) =>
        capabilities(generation, "softap"),
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();

    expect(
      await controller.start({
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      }),
    ).toBeNull();
    expect(calls.starts).toEqual([]);
    expect(controller.snapshot()).toMatchObject({
      phase: "failed",
      error: {
        code: "methodUnavailable",
        field: "method",
        retryable: true,
      },
    });
    expect(await controller.retry()).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      phase: "waitingForUserInput",
      error: null,
    });
  });

  test("does not switch methods if cancellation and network recovery fail", async () => {
    const { client } = createClient({
      cancel: async () => {
        throw new Error("raw system error");
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();

    expect(await controller.selectMethod("ble")).toBe(false);
    expect(controller.snapshot()).toMatchObject({
      generation: 1,
      method: "softap",
      phase: "failed",
      error: {
        code: "cancelFailed",
      },
    });
  });

  test("retries capability discovery after a preparation failure", async () => {
    let attempts = 0;
    const { client } = createClient({
      capabilities: async ({ generation }) => {
        attempts += 1;
        if (attempts === 1) {
          throw {
            code: "interfaceUnavailable",
            retryable: true,
          };
        }
        return capabilities(generation);
      },
    });
    const controller = new WifiOnboardingController(client);

    expect(await controller.prepare()).toBe(false);
    expect(controller.snapshot()).toMatchObject({
      generation: 1,
      phase: "failed",
      capabilities: null,
      error: { code: "interfaceUnavailable" },
    });
    expect(await controller.retry()).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      generation: 2,
      phase: "waitingForUserInput",
      error: null,
    });
  });

  test("does not regress progress when a delayed same-generation event arrives", async () => {
    const { client } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const start = controller.start({
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    });

    expect(controller.reportPhase(1, "waitingForDeviceNetwork")).toBe(true);
    expect(controller.reportPhase(1, "provisioning")).toBe(false);
    expect(controller.snapshot().phase).toBe("waitingForDeviceNetwork");
    await start;
  });

  test("does not start onboarding while a SoftAP scan owns the generation", async () => {
    let finishScan: ((devices: never[]) => void) | undefined;
    const { client, calls } = createClient({
      scanSoftAp: () =>
        new Promise((resolve) => {
          finishScan = resolve;
        }),
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const scan = controller.scanSoftAp();

    expect(
      await controller.start({
        method: "softap",
        softApSsid: "TS-3003E12345678-SETUP",
        pairingPin: "345678",
      }),
    ).toBeNull();
    expect(calls.starts).toEqual([]);

    finishScan?.([]);
    await scan;
  });
});
