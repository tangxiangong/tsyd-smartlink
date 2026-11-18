import { describe, expect, test } from "bun:test";
import {
  WIFI_STREAM_RESTART_INTERVAL_MS,
  WIFI_STREAM_SAMPLE_TIMEOUT_MS,
  WifiStreamHealth,
} from "../src/lib/wifi-stream-health";

describe("WifiStreamHealth", () => {
  test("requests a restart only after WiFi status outlives the sample timeout", () => {
    const health = new WifiStreamHealth();
    const sessionId = "wifi:192.168.4.1:18080";

    expect(health.observeStatus(sessionId, 1_000)).toBeNull();
    expect(health.observeStatus(sessionId, 1_000 + WIFI_STREAM_SAMPLE_TIMEOUT_MS)).toBeNull();
    expect(health.observeStatus(sessionId, 1_001 + WIFI_STREAM_SAMPLE_TIMEOUT_MS))
      .toBe("192.168.4.1:18080");
  });

  test("throttles restarts and stops requesting them when samples resume", () => {
    const health = new WifiStreamHealth();
    const sessionId = "wifi:192.168.4.1:18080";

    health.observeStatus(sessionId, 1_000);
    expect(health.observeStatus(sessionId, 3_001)).toBe("192.168.4.1:18080");
    health.finishRestart(sessionId);
    expect(health.observeStatus(sessionId, 3_500)).toBeNull();

    health.observeSample(sessionId, 3_600);
    expect(health.observeStatus(sessionId, 5_600)).toBeNull();
    expect(health.observeStatus(sessionId, 5_601)).toBe("192.168.4.1:18080");
    health.finishRestart(sessionId);
    expect(health.observeStatus(sessionId, 5_601 + WIFI_STREAM_RESTART_INTERVAL_MS - 1))
      .toBeNull();
  });

  test("requests a restart when both status and samples become silent", () => {
    const health = new WifiStreamHealth();
    const sessionId = "wifi:192.168.4.1:18080";

    expect(health.poll(sessionId, 1_000)).toBeNull();
    expect(health.poll(sessionId, 1_001 + WIFI_STREAM_SAMPLE_TIMEOUT_MS))
      .toBe("192.168.4.1:18080");
  });

  test("never restarts Bluetooth streams", () => {
    const health = new WifiStreamHealth();

    health.observeSample("ble:test", 1_000);
    expect(health.observeStatus("ble:test", 10_000)).toBeNull();
  });
});
