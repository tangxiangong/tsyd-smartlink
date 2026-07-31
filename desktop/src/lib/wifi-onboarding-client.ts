import { invoke } from "@tauri-apps/api/core";

export type WifiOnboardingMethod = "ble" | "softap" | "smartconfig";

export type WifiOnboardingPhase =
  | "idle"
  | "preparing"
  | "waitingForUserInput"
  | "provisioning"
  | "waitingForDeviceNetwork"
  | "connectingTelemetry"
  | "connected"
  | "cancelling"
  | "failed";

export type WifiOnboardingUnavailableReasonCode =
  | "bluetoothAdapterUnavailable"
  | "wifiAdapterUnavailable"
  | "noActiveIpv4Interface"
  | "softApRouteConflict"
  | "smartconfigUnverified";

export type WifiOnboardingErrorCode =
  | "cancelFailed"
  | "interfaceUnavailable"
  | "broadcastIsolated"
  | "deviceNotReceived"
  | "wifiCredentialsRejected"
  | "deviceNetworkUnreachable"
  | "setupCodeInvalid"
  | "networkRestoreFailed"
  | "methodUnavailable"
  | "operationBusy"
  | "timedOut"
  | "internal";

export type WifiOnboardingErrorField =
  | "method"
  | "targetSsid"
  | "targetPassword"
  | "setupCode"
  | "softApDevice"
  | "bssid"
  | "interface"
  | "timeout";

export type WifiOnboardingMethodCapability = {
  available: boolean;
  reasonCode: WifiOnboardingUnavailableReasonCode | null;
};

export type WifiOnboardingNetworkInterface = {
  id: string;
  name: string;
  kind: "wifi" | "ethernet" | "other";
  ipv4: string;
  isDefault: boolean;
};

export type WifiOnboardingCapabilities = {
  generation: number;
  bluetoothAdapterAvailable: boolean;
  wifiAdapterAvailable: boolean;
  currentWifiSsid: string | null;
  defaultInterfaceId: string | null;
  smartconfigInterfaces: WifiOnboardingNetworkInterface[];
  methods: Record<WifiOnboardingMethod, WifiOnboardingMethodCapability>;
};

export type WifiOnboardingSoftApDevice = {
  id: string;
  ssid: string;
  displayName: string;
  staMacSuffix: string;
  rssi: number;
};

export type WifiOnboardingEndpoint = {
  host: string;
  port: number;
};

export type WifiOnboardingStartResult = {
  generation: number;
  method: "softap" | "smartconfig";
  endpoint: WifiOnboardingEndpoint;
  deviceSessionId: number;
  deviceDisplayName: string;
};

type WifiOnboardingStartBase = {
  generation: number;
  targetSsid: string;
  targetPassword: string;
  setupCode: string;
};

export type WifiOnboardingSoftApStartRequest = WifiOnboardingStartBase & {
  method: "softap";
  softApDeviceId: string;
};

export type WifiOnboardingSmartConfigStartRequest =
  WifiOnboardingStartBase & {
    method: "smartconfig";
    bssid?: string;
    interfaceId?: string;
    timeoutSeconds?: number;
  };

export type WifiOnboardingStartRequest =
  | WifiOnboardingSoftApStartRequest
  | WifiOnboardingSmartConfigStartRequest;

export type WifiOnboardingStartInput =
  | Omit<WifiOnboardingSoftApStartRequest, "generation">
  | Omit<WifiOnboardingSmartConfigStartRequest, "generation">;

export type WifiOnboardingGenerationRequest = {
  generation: number;
};

export type WifiOnboardingClientErrorDetails = {
  code: WifiOnboardingErrorCode;
  field: WifiOnboardingErrorField | null;
  retryable: boolean;
};

export class WifiOnboardingClientError extends Error {
  readonly code: WifiOnboardingErrorCode;
  readonly field: WifiOnboardingErrorField | null;
  readonly retryable: boolean;

  constructor(details: WifiOnboardingClientErrorDetails) {
    super(details.code);
    this.name = "WifiOnboardingClientError";
    this.code = details.code;
    this.field = details.field;
    this.retryable = details.retryable;
  }
}

export type WifiOnboardingClient = {
  capabilities(
    request: WifiOnboardingGenerationRequest,
  ): Promise<WifiOnboardingCapabilities>;
  scanSoftAp(
    request: WifiOnboardingGenerationRequest,
  ): Promise<WifiOnboardingSoftApDevice[]>;
  start(
    request: WifiOnboardingStartRequest,
  ): Promise<WifiOnboardingStartResult>;
  cancel(request: WifiOnboardingGenerationRequest): Promise<void>;
};

export type WifiOnboardingInvoke = <T>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

const errorCodes = new Set<WifiOnboardingErrorCode>([
  "cancelFailed",
  "interfaceUnavailable",
  "broadcastIsolated",
  "deviceNotReceived",
  "wifiCredentialsRejected",
  "deviceNetworkUnreachable",
  "setupCodeInvalid",
  "networkRestoreFailed",
  "methodUnavailable",
  "operationBusy",
  "timedOut",
  "internal",
]);

const errorFields = new Set<WifiOnboardingErrorField>([
  "method",
  "targetSsid",
  "targetPassword",
  "setupCode",
  "softApDevice",
  "bssid",
  "interface",
  "timeout",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function normalizeWifiOnboardingError(
  error: unknown,
  fallbackCode: WifiOnboardingErrorCode = "internal",
): WifiOnboardingClientError {
  if (error instanceof WifiOnboardingClientError) return error;

  if (isRecord(error) && errorCodes.has(error.code as WifiOnboardingErrorCode)) {
    const field =
      typeof error.field === "string" &&
      errorFields.has(error.field as WifiOnboardingErrorField)
        ? (error.field as WifiOnboardingErrorField)
        : null;
    return new WifiOnboardingClientError({
      code: error.code as WifiOnboardingErrorCode,
      field,
      retryable: error.retryable !== false,
    });
  }

  return new WifiOnboardingClientError({
    code: fallbackCode,
    field: null,
    retryable: true,
  });
}

async function invokeNormalized<T>(
  invokeCommand: WifiOnboardingInvoke,
  command: string,
  request: object,
  fallbackCode: WifiOnboardingErrorCode,
): Promise<T> {
  try {
    return await invokeCommand<T>(command, { request });
  } catch (error) {
    throw normalizeWifiOnboardingError(error, fallbackCode);
  }
}

export function createWifiOnboardingClient(
  invokeCommand: WifiOnboardingInvoke = invoke as WifiOnboardingInvoke,
): WifiOnboardingClient {
  return {
    capabilities: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_capabilities",
        request,
        "internal",
      ),
    scanSoftAp: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_softap_scan",
        request,
        "internal",
      ),
    start: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_start",
        request,
        "internal",
      ),
    cancel: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_cancel",
        request,
        "cancelFailed",
      ),
  };
}

export const wifiOnboardingClient = createWifiOnboardingClient();
