export const WIFI_STREAM_SAMPLE_TIMEOUT_MS = 2_000;
export const WIFI_STREAM_RESTART_INTERVAL_MS = 2_000;

type WifiStreamHealthState = {
  observedAtMs: number;
  lastSampleAtMs: number | null;
  lastRestartAtMs: number | null;
  restartInFlight: boolean;
};

function wifiEndpoint(sessionId: string) {
  return sessionId.startsWith("wifi:") ? sessionId.slice("wifi:".length) : null;
}

export class WifiStreamHealth {
  private readonly sessions = new Map<string, WifiStreamHealthState>();

  observeSample(sessionId: string, receivedAtMs: number) {
    const endpoint = wifiEndpoint(sessionId);
    if (endpoint === null) return;
    const state = this.sessions.get(sessionId) ?? {
      observedAtMs: receivedAtMs,
      lastSampleAtMs: null,
      lastRestartAtMs: null,
      restartInFlight: false,
    };
    state.lastSampleAtMs = receivedAtMs;
    state.restartInFlight = false;
    this.sessions.set(sessionId, state);
  }

  observeStatus(sessionId: string, receivedAtMs: number) {
    return this.restartIfDue(sessionId, receivedAtMs);
  }

  poll(sessionId: string, observedAtMs: number) {
    return this.restartIfDue(sessionId, observedAtMs);
  }

  private restartIfDue(sessionId: string, observedAtMs: number) {
    const endpoint = wifiEndpoint(sessionId);
    if (endpoint === null) return null;

    const state = this.sessions.get(sessionId) ?? {
      observedAtMs,
      lastSampleAtMs: null,
      lastRestartAtMs: null,
      restartInFlight: false,
    };
    this.sessions.set(sessionId, state);

    const latestSampleOrObservation = state.lastSampleAtMs ?? state.observedAtMs;
    const sampleTimedOut = observedAtMs - latestSampleOrObservation > WIFI_STREAM_SAMPLE_TIMEOUT_MS;
    const restartThrottled = state.lastRestartAtMs !== null
      && observedAtMs - state.lastRestartAtMs < WIFI_STREAM_RESTART_INTERVAL_MS;
    if (!sampleTimedOut || restartThrottled || state.restartInFlight) return null;

    state.lastRestartAtMs = observedAtMs;
    state.restartInFlight = true;
    return endpoint;
  }

  finishRestart(sessionId: string) {
    const state = this.sessions.get(sessionId);
    if (state !== undefined) state.restartInFlight = false;
  }

  remove(sessionId: string) {
    this.sessions.delete(sessionId);
  }
}
