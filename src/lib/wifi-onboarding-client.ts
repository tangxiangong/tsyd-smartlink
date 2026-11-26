import { diagnosticInvoke } from "./runtime-log";

export type WifiOnboardingMethod = "ble" | "softap";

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
  | "softApRouteConflict"
  | "platformUnsupported";

export type WifiOnboardingErrorCode =
  | "cancelFailed"
  | "interfaceUnavailable"
  | "deviceNotReceived"
  | "pairingPinInvalid"
  | "pairingPinLocked"
  | "wifiCredentialsRejected"
  | "hostWifiCredentialsUnavailable"
  | "targetWifiBandUnsupported"
  | "targetWifiNotFound"
  | "deviceWifiScanFailed"
  | "wifiAuthenticationFailed"
  | "wifiAssociationFailed"
  | "wifiDhcpFailed"
  | "wifiSecurityUnsupported"
  | "wifiModuleUnavailable"
  | "wifiModeUnsupported"
  | "wifiProvisionSuperseded"
  | "wifiModuleError"
  | "softApJoinFailed"
  | "wlanAccessDenied"
  | "broadcastReplyBlocked"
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
  | "interface"
  | "timeout";

export type WifiOnboardingMethodCapability = {
  available: boolean;
  reasonCode: WifiOnboardingUnavailableReasonCode | null;
};

export type WifiOnboardingCapabilities = {
  generation: number;
  bluetoothAdapterAvailable: boolean;
  wifiAdapterAvailable: boolean;
  currentWifiPasswordSaved: boolean;
  currentWifiSsid: string | null;
  systemProvisioningProtocols: MobileWifiSystemProtocol[];
  prefixSoftApJoinAvailable?: boolean;
  methods: Record<WifiOnboardingMethod, WifiOnboardingMethodCapability>;
};

export type WifiOnboardingSoftApDevice = {
  id: string;
  ssid: string;
  displayName: string;
  productSuffix: string;
  rssi: number;
  mobileWifiProvisioning?: MobileWifiProvisioning;
};

export type WifiOnboardingEndpoint = {
  host: string;
  port: number;
};

export type WifiOnboardingStartResult = {
  wifiPasswordSaved?: boolean;
  generation: number;
  method: WifiOnboardingMethod;
  endpoint: WifiOnboardingEndpoint;
  deviceSessionId: number | null;
  /** Model-bearing BLE name or identity parsed from the SoftAP SSID; never an alias. */
  advertisedName: string;
  sourcePeripheralId: string | null;
  networkRecovery: "notRequired" | "restored" | "manualRequired";
};

export type WifiOnboardingBleStartRequest = {
  generation: number;
  method: "ble";
  peripheralId: string;
  advertisedName: string;
};

export type WifiOnboardingSoftApStartRequest = {
  generation: number;
  method: "softap";
  softApSsid?: string;
  pairingPin: string;
};

export type WifiOnboardingStartRequest =
  | WifiOnboardingBleStartRequest
  | WifiOnboardingSoftApStartRequest;

export type WifiOnboardingStartInput =
  | Omit<WifiOnboardingBleStartRequest, "generation">
  | Omit<WifiOnboardingSoftApStartRequest, "generation">;

export type MobileWifiSystemProtocol = "dpp" | "matter";

export type MobileWifiProvisioning =
  | { kind: "credentials" }
  | { kind: "system"; protocol: MobileWifiSystemProtocol };

export type MobileWifiOnboardingInput =
  | { kind: "savedPassword"; expectedSsid: string }
  | { kind: "password"; expectedSsid: string; password: string }
  | Extract<MobileWifiProvisioning, { kind: "system" }>;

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
  forgetSavedPassword(ssid: string): Promise<void>;
  scanSoftAp(
    request: WifiOnboardingGenerationRequest,
  ): Promise<WifiOnboardingSoftApDevice[]>;
  start(
    request: WifiOnboardingStartRequest,
    mobileInput?: MobileWifiOnboardingInput,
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
  "deviceNotReceived",
  "pairingPinInvalid",
  "pairingPinLocked",
  "wifiCredentialsRejected",
  "hostWifiCredentialsUnavailable",
  "targetWifiBandUnsupported",
  "targetWifiNotFound",
  "deviceWifiScanFailed",
  "wifiAuthenticationFailed",
  "wifiAssociationFailed",
  "wifiDhcpFailed",
  "wifiSecurityUnsupported",
  "wifiModuleUnavailable",
  "wifiModeUnsupported",
  "wifiProvisionSuperseded",
  "wifiModuleError",
  "softApJoinFailed",
  "wlanAccessDenied",
  "broadcastReplyBlocked",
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
  if (error instanceof Error && isRecord(error.cause) && errorCodes.has(error.cause.code as WifiOnboardingErrorCode)) return normalizeWifiOnboardingError(error.cause, fallbackCode);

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
  args: Record<string, unknown>,
  fallbackCode: WifiOnboardingErrorCode,
): Promise<T> {
  try {
    return await invokeCommand<T>(command, args);
  } catch (error) {
    throw normalizeWifiOnboardingError(error, fallbackCode);
  }
}

export function createWifiOnboardingClient(
  invokeCommand: WifiOnboardingInvoke = diagnosticInvoke as WifiOnboardingInvoke,
): WifiOnboardingClient {
  return {
    capabilities: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_capabilities",
        { request },
        "internal",
      ),
    forgetSavedPassword: (ssid) => invokeNormalized(invokeCommand, "wifi_onboarding_forget_saved_password", { ssid }, "internal"),
    scanSoftAp: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_softap_scan",
        { request },
        "internal",
      ),
    start: (request, mobileInput) =>
      invokeNormalized(
        invokeCommand,
        mobileInput ? "mobile_wifi_onboarding_start" : "wifi_onboarding_start",
        mobileInput ? { request, mobileInput } : { request },
        "internal",
      ),
    finalize: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_finalize",
        { request },
        "internal",
      ),
    restoreNetwork: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_restore_network",
        { request },
        "networkRestoreFailed",
      ),
    cancel: (request) =>
      invokeNormalized(
        invokeCommand,
        "wifi_onboarding_cancel",
        { request },
        "cancelFailed",
      ),
  };
}

export const wifiOnboardingClient = createWifiOnboardingClient();
