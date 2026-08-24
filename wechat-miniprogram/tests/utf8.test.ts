import assert from "node:assert/strict";
import test from "node:test";
import { decodeUtf8, encodeUtf8 } from "../miniprogram/protocol/utf8";

test("UTF-8 codec handles ASCII, Chinese, and supplementary characters", () => {
  const value = "TSYD 急救室 Wi-Fi 🚑";
  const expected = Buffer.from(value, "utf8");

  assert.deepEqual(encodeUtf8(value), new Uint8Array(expected));
  assert.equal(decodeUtf8(expected), value);
});

test("UTF-8 encoder replaces unpaired UTF-16 surrogates", () => {
  assert.deepEqual(encodeUtf8("a\ud800b"), new Uint8Array([0x61, 0xef, 0xbf, 0xbd, 0x62]));
});

test("UTF-8 decoder replaces malformed sequences", () => {
  assert.equal(decodeUtf8(new Uint8Array([0x61, 0xff, 0x62])), "a�b");
});
