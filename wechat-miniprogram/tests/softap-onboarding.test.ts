import assert from "node:assert/strict";
import test from "node:test";
import {
  deriveSoftApIdentity,
} from "../miniprogram/services/softap-identity";

test("SoftAP identity matches the desktop derivation vector", () => {
  assert.deepEqual(deriveSoftApIdentity("12345678"), {
    productSuffix: "12345678",
    ssid: "TSYD-12345678-SETUP",
    password: "H3IPFPQ6ETBZQKMTCPTF",
    displayName: "TS-3003E12345678",
  });
  assert.throws(() => deriveSoftApIdentity("1234567X"));
});
