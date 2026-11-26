import { describe, expect, test } from "bun:test";
import { cprAlarmLevel, describeCprFault } from "../src/lib/cpr-faults";
import { translate } from "../src/lib/i18n";

describe("describeCprFault", () => {
  test("resolves known status fault codes to concrete device faults", () => {
    const fault = describeCprFault(0x0101, (key, values) => translate("zh-CN", key, values));
    expect(fault).toMatchObject({ code: 0x0101, title: "按压硬件故障" });
    expect(fault.detail).not.toContain("0x");
  });

  test("does not expose unsupported status fault codes", () => {
    const fault = describeCprFault(0x1234, (key, values) => translate("en", key, values));
    expect(fault).toMatchObject({ code: 0x1234, title: "Invalid device status data" });
    expect(fault.detail).not.toContain("0x");
    expect(fault.title).not.toContain("0x");
  });

  test("uses the current status-frame meaning for slave controller fault 0x0601", () => {
    const fault = describeCprFault(0x0601, (key, values) => translate("zh-CN", key, values));
    expect(fault).toMatchObject({ code: 0x0601, title: "从控通信离线" });
  });
});


test("all MCC alarms have localized names and retain warning severity", () => {
  const warnings = new Set([0x0306, 0x010d, 0x010e, 0x0304, 0x0404, 0x0503]);
  for (const code of [0x0110, 0x0306, 0x0405, 0x0605, 0x010c, 0x010d, 0x010e, 0x010f, 0x0304, 0x0305, 0x0404, 0x0503]) {
    for (const locale of ["zh-CN", "en"] as const) {
      const fault = describeCprFault(code, (key, values) => translate(locale, key, values));
      expect(fault.title).not.toMatch(/Invalid|0x|realtime\./);
      if (locale === "en") expect(fault.title).not.toMatch(/\p{Script=Han}/u);
    }
    expect(cprAlarmLevel(code)).toBe(warnings.has(code) ? "WARN" : "ERROR");
  }
});
