import { describe, expect, test } from "bun:test";
import {
  ConnectionAttemptEvents,
  restoreKnownSessionAfterFailedAttempt,
} from "../src/lib/connection-attempt-events";

describe("ConnectionAttemptEvents", () => {
  test("a failed attempt cannot replay its sample into a later retry", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const sessionId = "ble:device-1";
    const failedGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "old-sample");
    attempts.cancel(sessionId, failedGeneration);

    const retryGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "new-sample");

    expect(attempts.commit(sessionId, retryGeneration)).toEqual(["new-sample"]);
  });

  test("a late event after disconnect is not buffered", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const sessionId = "wifi:192.168.4.1:18080";
    const generation = attempts.begin(sessionId);
    attempts.remove(sessionId);

    expect({
      captured: attempts.capture(sessionId, "late-sample"),
      committed: attempts.commit(sessionId, generation),
    }).toEqual({ captured: false, committed: [] });
  });

  test("a reconnect generation replaces buffered events for an existing session", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const sessionId = "ble:device-1";
    const staleGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "stale-sample");

    const reconnectGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "early-reconnect-sample");

    expect({
      stale: attempts.commit(sessionId, staleGeneration),
      reconnect: attempts.commit(sessionId, reconnectGeneration),
    }).toEqual({
      stale: [],
      reconnect: ["early-reconnect-sample"],
    });
  });

  test("keeps only the bounded tail of the active attempt", () => {
    const attempts = new ConnectionAttemptEvents<number>(2);
    const sessionId = "wifi:192.168.4.1:18080";
    const generation = attempts.begin(sessionId);
    attempts.capture(sessionId, 1);
    attempts.capture(sessionId, 2);
    attempts.capture(sessionId, 3);

    expect(attempts.commit(sessionId, generation)).toEqual([2, 3]);
  });

  test("a failed reconnect preserves an existing session event route", () => {
    const sessionId = "ble:device-1";
    const knownSessionIds = new Set([sessionId]);
    knownSessionIds.delete(sessionId);

    restoreKnownSessionAfterFailedAttempt(knownSessionIds, sessionId, true);

    expect(knownSessionIds.has(sessionId)).toBeTrue();
  });

  test("a failed first connection does not create a known event route", () => {
    const sessionId = "wifi:192.168.4.1:18080";
    const knownSessionIds = new Set([sessionId]);

    restoreKnownSessionAfterFailedAttempt(knownSessionIds, sessionId, false);

    expect(knownSessionIds.has(sessionId)).toBeFalse();
  });
});
