import {
  normalizeWifiOnboardingError,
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
};

export type WifiOnboardingBleOperation = (
  generation: number,
) => BleConnectAttemptResult | Promise<BleConnectAttemptResult>;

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
};

const progressPhaseOrder: WifiOnboardingPhase[] = [
  "provisioning",
  "waitingForDeviceNetwork",
  "connectingTelemetry",
];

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
  private state: WifiOnboardingControllerState = initialState;
  private nextGeneration = 1;
  private readonly listeners = new Set<WifiOnboardingControllerListener>();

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

  async startBle(operation: WifiOnboardingBleOperation): Promise<boolean> {
    if (!this.beginProvisioning("ble")) return false;
    const { generation } = this.state;
    try {
      const result = await operation(generation);
      if (!this.canComplete(generation)) return false;
      if (result === "pairing-required") {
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
      this.update({ ...this.state, phase: "connected" });
      return true;
    } catch (error) {
      if (this.canComplete(generation)) this.fail(error);
      return false;
    }
  }

  async start(
    request: WifiOnboardingStartInput,
    connectTelemetry?: WifiOnboardingTelemetryConnector,
  ): Promise<WifiOnboardingStartResult | null> {
    if (!this.beginProvisioning(request.method)) return null;
    const { generation } = this.state;

    try {
      const commandRequest: WifiOnboardingStartRequest =
        request.method === "softap"
          ? { ...request, generation }
          : { ...request, generation };
      const result = await this.client.start(commandRequest);
      if (!this.canComplete(generation)) return null;
      if (
        result.generation !== generation ||
        result.method !== request.method
      ) {
        this.fail(
          normalizeWifiOnboardingError(
            { code: "internal", retryable: true },
            "internal",
          ),
        );
        return null;
      }

      this.update({ ...this.state, phase: "connectingTelemetry" });
      if (connectTelemetry) {
        await connectTelemetry(
          result.endpoint,
          result,
          () => !this.canComplete(generation),
        );
        if (!this.canComplete(generation)) return null;
        this.update({ ...this.state, phase: "connected" });
      }
      return result;
    } catch (error) {
      if (this.canComplete(generation)) this.fail(error);
      return null;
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
    if (this.state.capabilities === null) {
      const { generation } = this.state;
      this.update({
        ...this.state,
        phase: "preparing",
        error: null,
      });
      return this.loadCapabilities(generation);
    }
    this.update({
      ...this.state,
      phase: "waitingForUserInput",
      error: null,
    });
    return true;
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
    return true;
  }

  private async cancelCurrent(): Promise<boolean> {
    const generation = this.state.generation;
    if (this.state.phase === "idle") return true;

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
