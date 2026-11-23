import { describe, expect, test } from "bun:test";
import {
  createWifiOnboardingClient,
  normalizeWifiOnboardingError,
  WifiOnboardingClientError,
  type MobileWifiOnboardingInput,
  type WifiOnboardingInvoke,
  type WifiOnboardingStartRequest,
} from "../src/lib/wifi-onboarding-client";

describe("wifi onboarding client", () => {
  test("uses the unified generation-carrying command DTOs", async () => {
    const calls: Array<{
      command: string;
      args: Record<string, unknown> | undefined;
    }> = [];
    const invoke: WifiOnboardingInvoke = async (command, args) => {
      calls.push({ command, args });
      return undefined as never;
    };
    const client = createWifiOnboardingClient(invoke);

    await client.capabilities({ generation: 4 });
    await client.scanSoftAp({ generation: 4 });
    await client.start({
      generation: 4,
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    });
    await client.cancel({ generation: 4 });

    expect(calls).toEqual([
      {
        command: "wifi_onboarding_capabilities",
        args: { request: { generation: 4 } },
      },
      {
        command: "wifi_onboarding_softap_scan",
        args: { request: { generation: 4 } },
      },
      {
        command: "wifi_onboarding_start",
        args: {
          request: {
            generation: 4,
            method: "softap",
            softApSsid: "TS-3003E12345678-SETUP",
            pairingPin: "345678",
          },
        },
      },
      {
        command: "wifi_onboarding_cancel",
        args: { request: { generation: 4 } },
      },
    ]);
  });

  test("routes both mobile provisioning inputs through the mobile command", async () => {
    const calls: Array<{ command: string; args: Record<string, unknown> | undefined }> = [];
    const client = createWifiOnboardingClient(async (command, args) => {
      calls.push({ command, args });
      return undefined as never;
    });
    const request: WifiOnboardingStartRequest = {
      generation: 4,
      method: "softap",
      softApSsid: "TS-3003E12345678-SETUP",
      pairingPin: "345678",
    };
    const inputs: MobileWifiOnboardingInput[] = [
      { kind: "password", expectedSsid: "Demo-2G", password: "test password" },
      { kind: "savedPassword", expectedSsid: "Demo-2G" },
      { kind: "system", protocol: "matter" },
    ];

    for (const input of inputs) await client.start(request, input);

    expect(calls).toEqual(inputs.map(mobileInput => ({
      command: "mobile_wifi_onboarding_start",
      args: { request, mobileInput },
    })));
  });

  test("keeps backend failures structured and never exposes raw system text", () => {
    const structured = normalizeWifiOnboardingError({
      code: "wifiCredentialsRejected",
      field: "targetPassword",
      retryable: false,
      message: "raw secret-bearing backend message",
    });
    const unknown = normalizeWifiOnboardingError(
      "SSID password raw system error",
    );

    expect(structured).toBeInstanceOf(WifiOnboardingClientError);
    expect({
      message: structured.message,
      code: structured.code,
      field: structured.field,
      retryable: structured.retryable,
    }).toEqual({
      message: "wifiCredentialsRejected",
      code: "wifiCredentialsRejected",
      field: "targetPassword",
      retryable: false,
    });
    expect(unknown.message).toBe("internal");
    expect(unknown).not.toHaveProperty("cause");
  });

  test("preserves the target-not-found error from the backend", () => {
    const error = normalizeWifiOnboardingError({
      code: "targetWifiNotFound",
      field: "targetSsid",
      retryable: true,
    });

    expect(error.code).toBe("targetWifiNotFound");
  });

  test("uses a cancel-specific fallback without preserving raw errors", async () => {
    const client = createWifiOnboardingClient(async () => {
      throw new Error("system command included a secret");
    });

    try {
      await client.cancel({ generation: 7 });
      throw new Error("expected cancellation to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(WifiOnboardingClientError);
      expect((error as WifiOnboardingClientError).code).toBe("cancelFailed");
      expect((error as Error).message).toBe("cancelFailed");
    }
  });
});
