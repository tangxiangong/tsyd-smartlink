import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSkylineStyles } from "../config/skyline-styles";

test("Skyline output keeps physical pixel sizes and modern pseudo-elements after minification", () => {
  const css = '.button:before{width:44PX;bottom:calc(68PX + env(safe-area-inset-bottom));box-shadow:0 .5Px 3PX #000}.button::after{width:88rpx}';
  assert.equal(normalizeSkylineStyles(css), '.button::before{width:44px;bottom:calc(68px + env(safe-area-inset-bottom));box-shadow:0 .5px 3px #000}.button::after{width:88rpx}');
});

test("normalization preserves literals, comments, and already-compatible CSS", () => {
  const css = '/* 44PX :before */ .icon::before{content:"44PX :before";background:url("/assets/44PX.svg");width:44px}';
  assert.equal(normalizeSkylineStyles(css), css);
  const normalized = normalizeSkylineStyles('.icon:after{width:44PX}');
  assert.equal(normalizeSkylineStyles(normalized), normalized);
});

test("pixel-like class names, custom properties and unquoted asset URLs retain their case", () => {
  const css = '.size44PX:before{--size44PX:44PX;background:url(/assets/icon44PX.svg);width:var(--size44PX);margin:-.5PX 0}';
  assert.equal(normalizeSkylineStyles(css), '.size44PX::before{--size44PX:44px;background:url(/assets/icon44PX.svg);width:var(--size44PX);margin:-.5px 0}');
});

test("URL payloads and quoted closing parentheses are not rewritten as selectors or dimensions", () => {
  const css = '.icon:after{background:url(data:image/svg+xml;name=:before44PX);mask:url("/assets/a)44PX.svg");height:2PX}';
  assert.equal(normalizeSkylineStyles(css), '.icon::after{background:url(data:image/svg+xml;name=:before44PX);mask:url("/assets/a)44PX.svg");height:2px}');
});
