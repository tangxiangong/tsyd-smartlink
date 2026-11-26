import { describe, expect, test } from "bun:test";
import {
  autoScannedList,
  pairingDialogRequiresAlias,
  requiresPairingDialog,
} from "../src/lib/device-selection";

describe("requiresPairingDialog", () => {
  test("a trusted device quick-connects over Bluetooth", () => {
    expect(requiresPairingDialog("bluetooth", { trusted: true })).toBe(false);
  });

  test("an untrusted device always pairs first", () => {
    expect(requiresPairingDialog("bluetooth", { trusted: false })).toBe(true);
  });

  test("WiFi onboarding never borrows Bluetooth trust to skip the dialog", () => {
    expect(requiresPairingDialog("wifi", { trusted: true })).toBe(true);
    expect(requiresPairingDialog("wifi", { trusted: false })).toBe(true);
  });
});

describe("pairingDialogRequiresAlias", () => {
  test("trusted Bluetooth credential recovery keeps the saved alias", () => {
    expect(pairingDialogRequiresAlias("bluetooth", { trusted: true })).toBe(false);
  });

  test("first pairing and every WiFi pairing still collect an alias", () => {
    expect(pairingDialogRequiresAlias("bluetooth", { trusted: false })).toBe(true);
    expect(pairingDialogRequiresAlias("wifi", { trusted: true })).toBe(true);
    expect(pairingDialogRequiresAlias("bluetooth", { trusted: true }, true)).toBe(true);
  });
});

describe("autoScannedList", () => {
  test("the Bluetooth list scans on open, in both connection kinds", () => {
    expect(autoScannedList("bluetooth", "ble")).toBe("bluetooth");
    expect(autoScannedList("bluetooth", "softap")).toBe("bluetooth");
    expect(autoScannedList("wifi", "ble")).toBe("bluetooth");
  });

  test("SoftAP scanning stays behind its button", () => {
    expect(autoScannedList("wifi", "softap")).toBeNull();
  });
});
