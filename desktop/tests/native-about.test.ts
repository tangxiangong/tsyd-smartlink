import { expect, test } from "bun:test";
import { nativeAboutMetadata } from "../src/lib/native-about";

test("native About explicitly overrides bundle fallback and uses the supplied app icon", () => {
  const icon = new Uint8Array([1, 2, 3, 4]);
  const metadata = nativeAboutMetadata("0.4.1", icon);
  expect(metadata.version).toBe("0.4.1");
  expect(metadata.shortVersion).toBe("");
  expect(metadata.icon).toBe(icon);
  expect(metadata.credits).toBe("");
  for (const contact of ["通盛易达", "https://tsydmed.com/", "4006-373-006", "tsydmed@126.com"]) {
    expect(metadata.copyright).toContain(contact);
  }
  expect(nativeAboutMetadata(null, icon).version).toBe("");
});
