import { invoke } from "@tauri-apps/api/core";

export type WifiOnboardingMethod = "ble" | "softap" | "smartconfig";

export type WifiOnboardingPhase =
  | "idle"
  | "preparing"
  | "waitingForUserInput"
  | "provisioning"
  | "waitingForDeviceNetwork"
  | "waitingForNetworkRestore"
  | "connectingTelemetry"
  | "connected"
  | "cancelling"
  | "failed";

export type WifiOnboardingUnavailableReasonCode =
  | "bluetoothAdapterUnavailable"
  | "wifiAdapterUnavailable"
  | "networkManagerUnavailable"
  | "noActiveIpv4Interface"
  | "softApRouteConflict";

export type WifiOnboardingErrorCode =
  | "cancelFailed"
  | "interfaceUnavailable"
  | "broadcastIsolated"
  | "deviceNotReceived"
  | "pairingPinInvalid"
  | "pairingPinLocked"
  | "wifiCredentialsRejected"
  | "hostWifiCredentialsUnavailable"
  | "targetWifiBandUnsupported"
  | "bssidUnavailable"
  | "softApJoinFailed"
  | "deviceNetworkUnreachable"
  | "networkRestoreFailed"
  | "methodUnavailable"
  | "operationBusy"
  | "timedOut"
  | "internal";

export type WifiOnboardingErrorField =
  | "method"
  | "targetSsid"
  | "targetPassword"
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
  productSuffix: string;
  rssi: number;
};

export type WifiOnboardingEndpoint = {
  host: string;
  port: number;
};

export type WifiOnboardingStartResult = {
  generation: number;
  method: WifiOnboardingMethod;
  endpoint: WifiOnboardingEndpoint;
  deviceSessionId: number | null;
  deviceDisplayName: string;
  sourcePeripheralId: string | null;
  networkRecovery: "notRequired" | "restored" | "manualRequired";
};

export type WifiOnboardingBleStartRequest = {
  generation: number;
  method: "ble";
  peripheralId: string;
  deviceDisplayName: string;
};

type WifiOnboardingTargetNetwork = {
  generation: number;
  targetSsid: string;
  targetPassword: string;
  targetOpenNetwork?: boolean;
};

export type WifiOnboardingSoftApStartRequest = {
  generation: number;
  method: "softap";
  softApSsid: string;
  pairingPin: string;
};

export type WifiOnboardingSmartConfigStartRequest =
  WifiOnboardingTargetNetwork & {
    method: "smartconfig";
    pairingPin: string;
    bssid?: string;
    interfaceId?: string;
    timeoutSeconds?: number;
  };

export type WifiOnboardingStartRequest =
  | WifiOnboardingBleStartRequest
  | WifiOnboardingSoftApStartRequest
  | WifiOnboardingSmartConfigStartRequest;

export type WifiOnboardingStartInput =
  | Omit<WifiOnboardingBleStartRequest, "generation">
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
  finalize(request: WifiOnboardingGenerationRequest): Promise<void>;
  restoreNetwork(request: WifiOnboardingGenerationRequest): Promise<void>;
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
  "pairingPinInvalid",
  "pairingPinLocked",
  "wifiCredentialsRejected",
  "hostWifiCredentialsUnavailable",
  "targetWifiBandUnsupported",
  "bssidUnavailable",
  "softApJoinFailed",
  "deviceNetworkUnreachable",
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
    finalize: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_finalize",
        request,
        "internal",
      ),
    restoreNetwork: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_restore_network",
        request,
        "networkRestoreFailed",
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
