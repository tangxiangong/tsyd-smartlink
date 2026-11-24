import {
  normalizeWifiOnboardingError,
  type MobileWifiOnboardingInput,
  type WifiOnboardingCapabilities,
  type WifiOnboardingClient,
  type WifiOnboardingClientError,
  type WifiOnboardingEndpoint,
  type WifiOnboardingErrorCode,
  type WifiOnboardingMethod,
  type WifiOnboardingPhase,
  type WifiOnboardingSoftApDevice,
  type WifiOnboardingStartInput,
  type WifiOnboardingStartRequest,
  type WifiOnboardingStartResult,
} from "./wifi-onboarding-client";
import type { BleConnectAttemptResult } from "./ble-client";
import type { BleDevice } from "./types";

export type WifiOnboardingControllerError = {
  code: WifiOnboardingErrorCode;
  field: WifiOnboardingClientError["field"];
  retryable: boolean;
};

export type WifiOnboardingControllerState = {
  generation: number;
  method: WifiOnboardingMethod;
  phase: WifiOnboardingPhase;
  capabilities: WifiOnboardingCapabilities | null;
  softApDevices: WifiOnboardingSoftApDevice[];
  isScanningSoftAp: boolean;
  error: WifiOnboardingControllerError | null;
  pendingResult: WifiOnboardingStartResult | null;
};

export type WifiOnboardingBleOperation = (
  generation: number,
) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;

export type WifiOnboardingBleRollback = (
  peripheralId: string,
) => void | Promise<void>;

export type WifiOnboardingTelemetryConnector = (
  endpoint: WifiOnboardingEndpoint,
  result: WifiOnboardingStartResult,
  isCancelled: () => boolean,
) => Promise<void>;

export type WifiOnboardingControllerListener = (
  state: WifiOnboardingControllerState,
) => void;

const initialState: WifiOnboardingControllerState = {
  generation: 0,
  method: "softap",
  phase: "idle",
  capabilities: null,
  softApDevices: [],
  isScanningSoftAp: false,
  error: null,
  pendingResult: null,
};

const progressPhaseOrder: WifiOnboardingPhase[] = [
  "provisioning",
  "waitingForDeviceNetwork",
  "waitingForNetworkRestore",
  "connectingTelemetry",
];
const ONBOARDING_SESSION_TIMEOUT_MS = 120_000;

export function wifiOnboardingUsesSessionTimeout(
  method: WifiOnboardingMethod,
): boolean {
  return method === "ble";
}

function controllerError(
  error: unknown,
  fallbackCode: WifiOnboardingErrorCode = "internal",
): WifiOnboardingControllerError {
  const normalized = normalizeWifiOnboardingError(error, fallbackCode);
  return {
    code: normalized.code,
    field: normalized.field,
    retryable: normalized.retryable,
  };
}

export class WifiOnboardingController {
  private networkRestoreInFlight = false;
  private state: WifiOnboardingControllerState = initialState;
  private nextGeneration = 1;
  private readonly listeners = new Set<WifiOnboardingControllerListener>();
  private sessionTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly client: WifiOnboardingClient,
    private readonly sharedGenerationAllocator?: () => number,
  ) {}

  snapshot(): WifiOnboardingControllerState {
    return this.state;
  }

  subscribe(listener: WifiOnboardingControllerListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  async forgetSavedPassword(ssid: string): Promise<void> {
    await this.client.forgetSavedPassword(ssid);
    this.clearSavedPasswordStatus(ssid);
  }

  private clearSavedPasswordStatus(ssid: string) {
    const capabilities = this.state.capabilities;
    if (capabilities?.currentWifiSsid === ssid && capabilities.currentWifiPasswordSaved) {
      this.update({ ...this.state, capabilities: { ...capabilities, currentWifiPasswordSaved: false } });
    }
  }

  async prepare(): Promise<boolean> {
    if (this.state.phase !== "idle") return false;
    const generation = this.allocateGeneration();
    this.update({
      ...initialState,
      generation,
      method: this.state.method,
      phase: "preparing",
    });
    return this.loadCapabilities(generation);
  }

  async selectMethod(method: WifiOnboardingMethod): Promise<boolean> {
    if (method === this.state.method && this.state.phase !== "idle") {
      return true;
    }
    if (!(await this.cancelCurrent())) return false;

    const generation = this.allocateGeneration();
    this.update({
      ...initialState,
      generation,
      method,
      phase: "preparing",
    });
    return this.loadCapabilities(generation);
  }

  async scanSoftAp(): Promise<WifiOnboardingSoftApDevice[] | null> {
    const { generation } = this.state;
    if (
      this.state.method !== "softap" ||
      this.state.capabilities?.prefixSoftApJoinAvailable ||
      this.state.isScanningSoftAp ||
      !this.methodAvailable("softap") ||
      !this.canAcceptUserAction()
    ) {
      return null;
    }

    this.update({
      ...this.state,
      isScanningSoftAp: true,
      error: null,
    });
    try {
      const devices = await this.client.scanSoftAp({ generation });
      if (!this.canApply(generation)) return null;
      this.update({
        ...this.state,
        softApDevices: devices,
        isScanningSoftAp: false,
      });
      return devices;
    } catch (error) {
      if (!this.canApply(generation)) return null;
      this.fail(error);
      return null;
    }
  }

  async startBle(
    device: Pick<BleDevice, "peripheralId" | "advertisedName">,
    operation: WifiOnboardingBleOperation,
    connectTelemetry?: WifiOnboardingTelemetryConnector,
    rollbackPeripheral?: WifiOnboardingBleRollback,
    mobileInput?: MobileWifiOnboardingInput,
  ): Promise<boolean> {
    if (!this.beginProvisioning("ble")) return false;
    const { generation } = this.state;
    try {
      const result = await operation(generation);
      if (!this.canComplete(generation)) {
        try {
          await rollbackPeripheral?.(device.peripheralId);
        } catch {
          // Cancellation already owns the user-visible error; rollback is best effort.
        }
        return false;
      }
      if (result === "pairing-required") {
        this.clearSessionTimeout();
        this.update({
          ...this.state,
          phase: "waitingForUserInput",
          error: null,
        });
        return false;
      }
      if (result === "failed") {
        this.fail(
          normalizeWifiOnboardingError(
            { code: "internal", retryable: true },
            "internal",
          ),
        );
        return false;
      }
      return (
        (await this.startPrepared(
          {
            generation,
            method: "ble",
            peripheralId: device.peripheralId,
            advertisedName: device.advertisedName,
          },
          connectTelemetry,
          mobileInput,
        )) !== null
      );
    } catch (error) {
      if (this.canComplete(generation)) this.fail(error);
      return false;
    }
  }

  async start(
    request: WifiOnboardingStartInput,
    connectTelemetry?: WifiOnboardingTelemetryConnector,
    mobileInput?: MobileWifiOnboardingInput,
  ): Promise<WifiOnboardingStartResult | null> {
    if (!this.beginProvisioning(request.method)) return null;
    const { generation } = this.state;

    return this.startPrepared({ ...request, generation }, connectTelemetry, mobileInput);
  }

  async restoreNetwork(
    connectTelemetry?: WifiOnboardingTelemetryConnector,
  ): Promise<boolean> {
    const { generation, pendingResult } = this.state;
    if (this.state.phase !== "waitingForNetworkRestore") {
      return false;
    }
    if (this.networkRestoreInFlight) return false;
    this.networkRestoreInFlight = true;
    try {
      await this.client.restoreNetwork({ generation });
      if (!this.canComplete(generation)) return false;
      if (pendingResult === null) {
        this.clearSessionTimeout();
        this.update({
          ...this.state,
          phase: "failed",
          error: controllerError({ code: "softApJoinFailed", retryable: true }),
        });
        return true;
      }
      this.update({ ...this.state, phase: "connectingTelemetry" });
      if (connectTelemetry) {
        await connectTelemetry(
          pendingResult.endpoint,
          pendingResult,
          () => !this.canComplete(generation),
        );
      }
      if (!this.canComplete(generation)) return false;
      await this.client.finalize({ generation });
      if (!this.canComplete(generation)) return false;
      this.clearSessionTimeout();
      this.update({ ...this.state, phase: "connected", pendingResult: null });
      return true;
    } catch (error) {
      if (this.canComplete(generation)) {
        this.update({
          ...this.state,
          phase: "waitingForNetworkRestore",
          error: controllerError(error, "networkRestoreFailed"),
        });
      }
      return false;
    } finally {
      this.networkRestoreInFlight = false;
    }
  }

  reportPhase(generation: number, phase: WifiOnboardingPhase): boolean {
    const currentIndex = progressPhaseOrder.indexOf(this.state.phase);
    const requestedIndex = progressPhaseOrder.indexOf(phase);
    if (
      !this.canComplete(generation) ||
      requestedIndex < 0 ||
      (currentIndex >= 0 && requestedIndex < currentIndex)
    ) {
      return false;
    }
    this.update({ ...this.state, phase });
    return true;
  }

  markConnected(generation: number): boolean {
    if (!this.canComplete(generation)) return false;
    this.update({ ...this.state, phase: "connected", error: null });
    return true;
  }

  async retry(): Promise<boolean> {
    if (this.state.phase !== "failed") return false;
    const generation = this.allocateGeneration();
    this.update({
      ...initialState,
      generation,
      method: this.state.method,
      phase: "preparing",
    });
    return this.loadCapabilities(generation);
  }

  async cancel(): Promise<boolean> {
    return this.cancelCurrent();
  }

  private async loadCapabilities(generation: number): Promise<boolean> {
    try {
      const capabilities = await this.client.capabilities({ generation });
      if (
        !this.canApply(generation) ||
        capabilities.generation !== generation
      ) {
        return false;
      }
      this.update({
        ...this.state,
        capabilities,
        phase: "waitingForUserInput",
        error: null,
      });
      return true;
    } catch (error) {
      if (this.canApply(generation)) this.fail(error);
      return false;
    }
  }

  private async startPrepared(
    commandRequest: WifiOnboardingStartRequest,
    connectTelemetry?: WifiOnboardingTelemetryConnector,
    mobileInput?: MobileWifiOnboardingInput,
  ): Promise<WifiOnboardingStartResult | null> {
    const { generation, method } = commandRequest;
    let result: WifiOnboardingStartResult;
    const capabilities = this.state.capabilities;
    const input = mobileInput ?? (capabilities?.currentWifiPasswordSaved && capabilities.currentWifiSsid
      ? { kind: "savedPassword" as const, expectedSsid: capabilities.currentWifiSsid }
      : undefined);
    try {
      result = await this.client.start(commandRequest, input);
    } catch (error) {
      if (this.canComplete(generation)) {
        const normalized = controllerError(error);
        if (input?.kind === "savedPassword" && ["wifiAuthenticationFailed", "wifiCredentialsRejected", "hostWifiCredentialsUnavailable"].includes(normalized.code)) {
          this.clearSavedPasswordStatus(input.expectedSsid);
        }
        if (normalized.code === "networkRestoreFailed") {
          this.clearSessionTimeout();
          this.update({
            ...this.state,
            phase: "waitingForNetworkRestore",
            error: normalized,
          });
        } else {
          this.fail(error);
        }
      }
      return null;
    }
    if (!this.canComplete(generation)) return null;
    if (result.generation !== generation || result.method !== method) {
      await this.cleanupFailedHandoff(generation);
      if (this.canApply(generation)) {
        this.fail({ code: "internal", retryable: true });
      }
      return null;
    }
    const current = this.state.capabilities;
    if (input?.kind === "password" && input.password.length > 0 && result.wifiPasswordSaved
      && current?.currentWifiSsid === input.expectedSsid) {
      this.update({ ...this.state, capabilities: { ...current, currentWifiPasswordSaved: true } });
    }
    if (result.networkRecovery === "manualRequired") {
      this.update({
        ...this.state,
        phase: "waitingForNetworkRestore",
        pendingResult: result,
      });
      return result;
    }

    this.update({
      ...this.state,
      phase: "connectingTelemetry",
      pendingResult: result,
    });
    try {
      if (connectTelemetry) {
        await connectTelemetry(result.endpoint, result, () =>
          !this.canComplete(generation),
        );
      }
      if (!this.canComplete(generation)) return null;
      await this.client.finalize({ generation });
      if (!this.canComplete(generation)) return null;
      this.clearSessionTimeout();
      this.update({ ...this.state, phase: "connected", pendingResult: null });
      return result;
    } catch (error) {
      await this.cleanupFailedHandoff(generation);
      if (this.canApply(generation)) this.fail(error);
      return null;
    }
  }

  private async cleanupFailedHandoff(generation: number): Promise<void> {
    try {
      await this.client.cancel({ generation });
    } catch {
      // The original onboarding error remains the user-facing failure.
    }
  }

  private beginProvisioning(method: WifiOnboardingMethod): boolean {
    if (
      method !== this.state.method ||
      !this.methodAvailable(method) ||
      this.state.isScanningSoftAp ||
      !this.canAcceptUserAction()
    ) {
      if (
        method === this.state.method &&
        this.canAcceptUserAction() &&
        !this.methodAvailable(method)
      ) {
        this.fail(
          normalizeWifiOnboardingError(
            {
              code: "methodUnavailable",
              field: "method",
              retryable: true,
            },
            "methodUnavailable",
          ),
        );
      }
      return false;
    }
    this.update({
      ...this.state,
      phase: "provisioning",
      isScanningSoftAp: false,
      error: null,
    });
    this.armSessionTimeout(this.state.generation, method);
    return true;
  }

  private async cancelCurrent(): Promise<boolean> {
    const generation = this.state.generation;
    if (this.state.phase === "idle") return true;

    this.clearSessionTimeout();
    this.update({
      ...this.state,
      phase: "cancelling",
      isScanningSoftAp: false,
      error: null,
    });
    try {
      await this.client.cancel({ generation });
    } catch (error) {
      if (this.state.generation === generation) {
        this.update({
          ...this.state,
          phase: "failed",
          error: controllerError(error, "cancelFailed"),
        });
      }
      return false;
    }

    if (this.state.generation !== generation) return false;
    this.update({
      ...initialState,
      generation: this.allocateGeneration(),
      method: this.state.method,
    });
    return true;
  }

  private methodAvailable(method: WifiOnboardingMethod): boolean {
    return this.state.capabilities?.methods[method].available === true;
  }

  private canAcceptUserAction(): boolean {
    return (
      this.state.phase === "waitingForUserInput" ||
      this.state.phase === "failed"
    );
  }

  private canApply(generation: number): boolean {
    return (
      this.state.generation === generation &&
      this.state.phase !== "cancelling" &&
      this.state.phase !== "idle"
    );
  }

  private canComplete(generation: number): boolean {
    return this.canApply(generation) && this.state.phase !== "failed";
  }

  private fail(error: unknown): void {
    this.clearSessionTimeout();
    this.update({
      ...this.state,
      phase: "failed",
      isScanningSoftAp: false,
      error: controllerError(error),
    });
  }

  private allocateGeneration(): number {
    if (this.sharedGenerationAllocator) {
      return this.sharedGenerationAllocator();
    }
    const generation = this.nextGeneration;
    this.nextGeneration += 1;
    return generation;
  }

  private armSessionTimeout(
    generation: number,
    method: WifiOnboardingMethod,
  ): void {
    this.clearSessionTimeout();
    if (!wifiOnboardingUsesSessionTimeout(method)) return;
    this.sessionTimeout = setTimeout(() => {
      if (!this.canComplete(generation)) return;
      void this.cleanupFailedHandoff(generation).finally(() => {
        if (this.canComplete(generation)) {
          this.fail({ code: "timedOut", retryable: true });
        }
      });
    }, ONBOARDING_SESSION_TIMEOUT_MS);
  }

  private clearSessionTimeout(): void {
    if (this.sessionTimeout !== null) {
      clearTimeout(this.sessionTimeout);
      this.sessionTimeout = null;
    }
  }

  private update(state: WifiOnboardingControllerState): void {
    this.state = state;
    this.listeners.forEach((listener) => listener(state));
  }
}

let nextSharedGeneration = Date.now() * 1024;

export function allocateWifiOnboardingGeneration(): number {
  nextSharedGeneration += 1;
  if (!Number.isSafeInteger(nextSharedGeneration)) {
    nextSharedGeneration = Date.now() * 1024;
  }
  return nextSharedGeneration;
}
