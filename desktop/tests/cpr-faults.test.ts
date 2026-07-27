import { describe, expect, test } from "bun:test";
import { describeCprFault } from "../src/lib/cpr-faults";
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
