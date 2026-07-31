import { describe, expect, test } from "bun:test";
import { WifiOnboardingController } from "../src/lib/wifi-onboarding-controller";
import type {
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
          ? "bluetoothAdapterUnavailable" as const
          : id === "softap"
            ? "wifiAdapterUnavailable" as const
            : "smartconfigUnverified" as const
        : null,
  });
  return {
    generation,
    bluetoothAdapterAvailable: unavailable !== "ble",
    wifiAdapterAvailable: unavailable !== "softap",
    currentWifiSsid: "Clinic-2G",
    defaultInterfaceId: "en0",
    smartconfigInterfaces: [
      {
        id: "en0",
        name: "Ethernet",
        kind: "ethernet",
        ipv4: "192.168.1.5",
        isDefault: true,
      },
    ],
    methods: {
      ble: method("ble"),
      softap: method("softap"),
      smartconfig: method("smartconfig"),
    },
  };
}

function result(
  generation: number,
  method: "softap" | "smartconfig" = "softap",
): WifiOnboardingStartResult {
  return {
    generation,
    method,
    endpoint: { host: "192.168.1.44", port: 18080 },
    deviceSessionId: 9,
    deviceDisplayName: "TSYD Device",
  };
}

function createClient(overrides: Partial<WifiOnboardingClient> = {}) {
  const calls = {
    capabilities: [] as number[],
    scans: [] as number[],
    starts: [] as number[],
    cancels: [] as number[],
  };
  const client: WifiOnboardingClient = {
    capabilities: async ({ generation }) => {
      calls.capabilities.push(generation);
      return capabilities(generation);
    },
    scanSoftAp: async ({ generation }) => {
      calls.scans.push(generation);
      return [];
    },
    start: async (request) => {
      calls.starts.push(request.generation);
      return result(request.generation, request.method);
    },
    cancel: async ({ generation }) => {
      calls.cancels.push(generation);
    },
    ...overrides,
  };
  return { client, calls };
}

describe("WifiOnboardingController", () => {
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
          code: "setupCodeInvalid",
          field: "setupCode",
          retryable: true,
        };
      },
    });
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.start({
      method: "softap",
      softApDeviceId: "setup-aabbcc",
      targetSsid: "Clinic-2G",
      targetPassword: "synthetic-password",
      setupCode: "SYNTHETIC-SETUP-CODE",
    });
    expect(controller.snapshot().error?.code).toBe("setupCodeInvalid");

    expect(await controller.selectMethod("smartconfig")).toBe(true);
    expect(calls.cancels).toEqual([1]);
    expect(controller.snapshot()).toMatchObject({
      generation: 3,
      method: "smartconfig",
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
      softApDeviceId: "setup-aabbcc",
      targetSsid: "Clinic-2G",
      targetPassword: "synthetic-password",
      setupCode: "SYNTHETIC-SETUP-CODE",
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
    await controller.selectMethod("smartconfig");
    finishScan?.([]);

    expect(await scan).toBeNull();
    expect(controller.snapshot()).toMatchObject({
      method: "smartconfig",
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
      await controller.startBle(async (generation) => {
        observed.push(generation);
        return "connected";
      }),
    ).toBe(true);
    expect(observed).toEqual([3]);
    expect(calls.starts).toEqual([]);
    expect(controller.snapshot().phase).toBe("connected");
  });

  test("preserves the BLE pairing retry result from the existing callback API", async () => {
    const { client, calls } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    await controller.selectMethod("ble");

    expect(
      await controller.startBle(async () => "pairing-required"),
    ).toBe(false);
    expect(calls.starts).toEqual([]);
    expect(controller.snapshot()).toMatchObject({
      phase: "waitingForUserInput",
      error: null,
    });
  });

  test("connects telemetry only after onboarding returns the current generation", async () => {
    const { client } = createClient();
    const controller = new WifiOnboardingController(client);
    await controller.prepare();
    const phases: string[] = [];
    controller.subscribe((state) => phases.push(state.phase));

    const onboarding = await controller.start(
      {
        method: "softap",
        softApDeviceId: "setup-aabbcc",
        targetSsid: "Clinic-2G",
        targetPassword: "synthetic-password",
        setupCode: "SYNTHETIC-SETUP-CODE",
      },
      async (endpoint) => {
        expect(endpoint).toEqual({ host: "192.168.1.44", port: 18080 });
      },
    );

    expect(onboarding).toEqual(result(1));
    expect(phases).toContain("provisioning");
    expect(phases).toContain("connectingTelemetry");
    expect(controller.snapshot().phase).toBe("connected");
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
        softApDeviceId: "device",
        targetSsid: "Clinic-2G",
        targetPassword: "secret",
        setupCode: "TSYD1-TEST",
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
        softApDeviceId: "setup-aabbcc",
        targetSsid: "Clinic-2G",
        targetPassword: "synthetic-password",
        setupCode: "SYNTHETIC-SETUP-CODE",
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

    expect(await controller.selectMethod("smartconfig")).toBe(false);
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
      generation: 1,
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
      softApDeviceId: "setup-aabbcc",
      targetSsid: "Clinic-2G",
      targetPassword: "synthetic-password",
      setupCode: "SYNTHETIC-SETUP-CODE",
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
        softApDeviceId: "setup-aabbcc",
        targetSsid: "Clinic-2G",
        targetPassword: "synthetic-password",
        setupCode: "SYNTHETIC-SETUP-CODE",
      }),
    ).toBeNull();
    expect(calls.starts).toEqual([]);

    finishScan?.([]);
    await scan;
  });
});
