import assert from "node:assert/strict";
import test from "node:test";
import {
  parseSoftApIdentity,
  parseSoftApProductSuffix,
} from "../miniprogram/services/softap-identity";

test("SoftAP identity matches the desktop numbered-product vector", () => {
  assert.deepEqual(parseSoftApIdentity("TS-3003E12345678-SETUP"), {
    productSuffix: "12345678",
    ssid: "TS-3003E12345678-SETUP",
    password: "TSYD345678",
    displayName: "TS-3003E12345678",
  });
});

test("SoftAP identity falls back to the shared PSK for unnumbered products", () => {
  assert.deepEqual(parseSoftApIdentity("TS-5000X-SETUP"), {
    productSuffix: "",
    ssid: "TS-5000X-SETUP",
    password: "TSYD123456",
    displayName: "TS-5000X",
  });
});

test("SoftAP identity trims surrounding whitespace before parsing", () => {
  assert.equal(parseSoftApIdentity("  TS-5000X87654321-SETUP  ")?.password, "TSYD654321");
});

test("SoftAP identity rejects SSIDs outside the product setup scheme", () => {
  assert.equal(parseSoftApIdentity("OTHER-SETUP"), null);
  assert.equal(parseSoftApIdentity("TS--SETUP"), null);
  assert.equal(parseSoftApIdentity("TS-3003E12345678"), null);
  assert.equal(parseSoftApIdentity("TSYD-12345678-SETUP"), null);
  assert.equal(parseSoftApIdentity(`TS-${"3".repeat(30)}-SETUP`), null);
});

test("SoftAP product suffix only counts an eight-digit tail", () => {
  assert.equal(parseSoftApProductSuffix("TS-3003E12345678-SETUP"), "12345678");
  assert.equal(parseSoftApProductSuffix("TS-5000X-SETUP"), "");
  assert.equal(parseSoftApProductSuffix("TS-5000X87654321-SETUP"), "87654321");
  assert.equal(parseSoftApProductSuffix("TS-3003EA1B2C3-SETUP"), "");
  assert.equal(parseSoftApProductSuffix("OTHER-SETUP"), null);
});
