import { describe, expect, test } from "bun:test";
import {
  ConnectionAttemptEvents,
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

    expect(attempts.commit(sessionId, retryGeneration, "current")).toEqual(["new-sample"]);
  });

  test("a late event after disconnect is not buffered", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const sessionId = "wifi:192.168.4.1:18080";
    const generation = attempts.begin(sessionId);
    attempts.cancel(sessionId, generation);

    expect({
      captured: attempts.capture(sessionId, "late-sample"),
      committed: attempts.commit(sessionId, generation, "current"),
    }).toEqual({ captured: false, committed: null });
  });

  test("a reconnect generation replaces buffered events for an existing session", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const sessionId = "ble:device-1";
    const staleGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "stale-sample");

    const reconnectGeneration = attempts.begin(sessionId);
    attempts.capture(sessionId, "early-reconnect-sample");

    expect({
      stale: attempts.commit(sessionId, staleGeneration, "current"),
      reconnect: attempts.commit(sessionId, reconnectGeneration, "current"),
    }).toEqual({
      stale: null,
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

    expect(attempts.commit(sessionId, generation, "current")).toEqual([2, 3]);
  });

  test("a disconnect during bootstrap rejects registration of that connection", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const generation = attempts.begin("wifi:device");
    attempts.noteDisconnected("wifi:device", "current");
    expect(attempts.commit("wifi:device", generation, "current")).toBeNull();
  });

  test("a delayed disconnect from the previous connection preserves the replacement", () => {
    const attempts = new ConnectionAttemptEvents<string>();
    const generation = attempts.begin("ble:device");
    attempts.noteDisconnected("ble:device", "old");
    attempts.capture("ble:device", "first-status");
    expect(attempts.commit("ble:device", generation, "current")).toEqual(["first-status"]);
  });
});
