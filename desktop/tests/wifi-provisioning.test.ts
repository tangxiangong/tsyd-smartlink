import { describe, expect, test } from "bun:test";
import {
  isWifiProvisionMethodImplemented,
  wifiProvisionMethods,
} from "../src/lib/wifi-provisioning";

describe("WiFi provisioning methods", () => {
  test("defines three mutually exclusive methods and only enables BLE", () => {
    expect(wifiProvisionMethods.map((method) => method.id)).toEqual([
      "ble",
      "softap",
      "smartconfig",
    ]);
    expect(isWifiProvisionMethodImplemented("ble")).toBe(true);
    expect(isWifiProvisionMethodImplemented("softap")).toBe(false);
    expect(isWifiProvisionMethodImplemented("smartconfig")).toBe(false);
  });
});
