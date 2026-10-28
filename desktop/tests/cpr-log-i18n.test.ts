import { describe, expect, test } from "bun:test";
import {
  describeCprLog,
  localizeCprLog,
  SUPPORTED_CPR_LOG_CODES,
} from "../src/lib/cpr-log-i18n";
import type { MachineLog } from "../src/lib/types";

describe("CPR log localization", () => {
  test("provides a complete English facade for every supported device event", () => {
    expect(SUPPORTED_CPR_LOG_CODES).toHaveLength(54);

    for (const code of SUPPORTED_CPR_LOG_CODES) {
      const description = describeCprLog(code, 0x2a01, 0x6404, "en");
      expect(description.module).not.toMatch(/\p{Script=Han}/u);
      expect(description.event).not.toMatch(/\p{Script=Han}/u);
      expect(description.summary).not.toMatch(/\p{Script=Han}/u);
    }
  });

  test("keeps the event catalog grouped under the seven firmware module IDs", () => {
    const counts = Array.from({ length: 7 }, (_, index) =>
      SUPPORTED_CPR_LOG_CODES.filter((code) => (code >> 8) === index + 1).length,
    );

    expect(counts).toEqual([16, 3, 6, 5, 3, 11, 10]);
  });

  test("renders the carbon dioxide module and events with chemical notation", () => {
    expect(describeCprLog(0x0401, 0, 0, "zh-CN")).toMatchObject({
      module: "EtCO₂ 监测",
      event: "CO₂ 硬件故障",
    });
    expect(describeCprLog(0x0402, 0, 0, "en")).toMatchObject({
      module: "EtCO₂ Monitoring",
      event: "CO₂ Sample",
    });
  });

  test("rebuilds variable event text in the selected locale", () => {
    expect(describeCprLog(0x0301, 0x1801, 0, "zh-CN")).toEqual({
      module: "电池管理",
      event: "低电量",
      summary: "1号电池剩余电量 24%",
    });
    expect(describeCprLog(0x0301, 0x1801, 0, "en")).toEqual({
      module: "Battery Management",
      event: "Low Battery",
      summary: "Battery 1 remaining charge: 24%",
    });
  });

  test("identifies the peripheral that failed the hardware self-check", () => {
    expect(describeCprLog(0x0603, 0x0320, 0x0305, "zh-CN")).toEqual({
      module: "系统",
      event: "从控板通信自检故障",
      summary: "从控板 SPI 通信自检失败，请检查从控板供电和 SPI 连接",
    });
    expect(describeCprLog(0x0603, 0x0320, 0x0305, "en")).toEqual({
      module: "System",
      event: "Slave Controller Communication Self-Check Fault",
      summary: "Slave controller SPI communication self-check failed. Check slave controller power and the SPI connection",
    });
  });

  test("keeps reset faults distinct from peripheral self-check failures", () => {
    expect(describeCprLog(0x0603, 0xe204, 0x0011, "zh-CN")).toEqual({
      module: "系统",
      event: "任务看门狗超时",
      summary: "系统因任务看门狗超时复位，超时任务：按压控制、从控通信",
    });
  });

  test("describes damaged log storage without exposing protocol fields", () => {
    expect(describeCprLog(0x0607, 0x0102, 0xffac, "zh-CN")).toEqual({
      module: "系统",
      event: "日志存储故障",
      summary: "日志文件系统元数据损坏，已停止持久化并保留现场数据",
    });
  });

  test("describes a stopped wireless startup loop in both locales", () => {
    expect(describeCprLog(0x0502, 0x0307, 0x010a, "zh-CN")).toEqual({
      module: "无线通信",
      event: "无线模组故障",
      summary: "Wi-Fi、桌面蓝牙、PO50B连续 3 次启动失败，设备已断电并停止自动重试",
    });
    expect(describeCprLog(0x0502, 0x0307, 0x010a, "en")).toEqual({
      module: "Wireless Communication",
      event: "Wireless Module Fault",
      summary: "Wi-Fi, desktop Bluetooth, PO50B failed to start 3 consecutive times. The device powered it off and stopped automatic retries",
    });
  });

  test("describes confirmed wireless and peripheral state edges", () => {
    expect(describeCprLog(0x0501, 0x0101, 0x0101, "zh-CN")).toMatchObject({
      event: "无线链路状态",
      summary: "WiFi已连接",
    });
    expect(describeCprLog(0x060a, 0x0405, 420, "zh-CN")).toMatchObject({
      event: "外设状态",
      summary: "通气风扇已开启",
    });
    expect(describeCprLog(0x0609, 2, 0, "en").summary).toBe(
      "Safe shutdown was cancelled because logs could not be saved; the device continues running",
    );
  });

  test("describes optical start rejection and CO2 silence without raw reason codes", () => {
    expect(describeCprLog(0x0101, 0x02ff, 0x001e, "zh-CN").summary).toBe(
      "启动被拒绝：光耦传感器离线，电机未启动",
    );
    expect(describeCprLog(0x0403, 0x0100, 0x0008, "zh-CN").summary).toBe(
      "二氧化碳传感器已离线：连续 3 秒未收到完整有效数据",
    );
    expect(describeCprLog(0x0403, 0x0100, 0x0008, "en").summary).not.toContain("reason 8");
  });

  test("relocalizes an existing realtime or historical record after a language change", () => {
    const log: MachineLog = {
      id: "stored-20260723-17",
      date: "2026-07-23",
      time: "10:00:00",
      level: "WARN",
      module: "电池管理",
      event: "低电量",
      summary: "1号电池剩余电量 24%",
      integrity: "已校验",
      deviceEvent: { code: 0x0301, arg0: 0x1801, arg1: 0 },
    };

    expect(localizeCprLog(log, "en")).toMatchObject({
      module: "Battery Management",
      event: "Low Battery",
      summary: "Battery 1 remaining charge: 24%",
    });
  });

  test("keeps the history list renderable when a record cannot be localized", () => {
    const supported: MachineLog = {
      id: "stored-supported",
      date: "2026-07-23",
      time: "10:00:00",
      level: "WARN",
      module: "电池管理",
      event: "低电量",
      summary: "1号电池剩余电量 24%",
      integrity: "已校验",
      deviceEvent: { code: 0x0301, arg0: 0x1801, arg1: 0 },
    };
    const unsupported: MachineLog = {
      ...supported,
      id: "stored-unsupported",
      module: "系统",
      event: "既有历史事件",
      summary: "后端已解析的可读历史记录",
      deviceEvent: { code: 0x06ff, arg0: 0, arg1: 0 },
    };

    const localized = [supported, unsupported].map((log) => localizeCprLog(log, "en"));

    expect(localized).toHaveLength(2);
    expect(localized[0]?.module).toBe("Battery Management");
    expect(localized[1]).toEqual(unsupported);
  });
});

test("optical alarm live summaries carry the activated cause in both languages", () => {
  const cases: [number[], string][] = [[[1, 2, 20, 24, 3, 3, 20, 24, 1, 1, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0], "偏差4 mm"], [[2, 1, 81, 0, 2, 3, 20, 20, 1, 1, 20, 0, 0, 0, 0, 0, 0, 1, 20, 0], "A路通信离线"], [[3, 1, 82, 0, 1, 3, 20, 20, 1, 1, 0, 0, 20, 0, 0, 0, 0, 2, 20, 0], "B路通信离线"], [[1, 3, 21, 0, 3, 3, 60, 20, 4, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "A路位型错误"], [[1, 3, 22, 0, 3, 3, 20, 60, 1, 4, 0, 0, 0, 0, 0, 5, 0, 2, 5, 0], "B路位型错误"], [[1, 4, 21, 0, 3, 3, 73, 20, 1, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "深度超出0～72 mm"], [[1, 5, 21, 0, 3, 3, 30, 20, 8, 1, 0, 0, 0, 0, 5, 0, 0, 1, 5, 0], "未知或组合采样状态"], [[1, 6, 43, 0, 3, 3, 20, 20, 2, 2, 0, 0, 0, 0, 0, 0, 10, 3, 10, 0], "无有效遮挡"], [[1, 7, 23, 0, 3, 3, 60, 73, 4, 1, 0, 0, 0, 0, 5, 5, 0, 3, 5, 0], "多种采样异常"], [[1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 3, 20, 0], "通信离线"], [[1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], "触发诊断未保留"]];
  for (const [p, expected] of cases) {
    const arg0 = p[0] | (p[1] << 8), arg1 = p[2] | (p[3] << 8);
    expect(describeCprLog(0x060b, arg0, arg1, "zh-CN").summary).toContain(expected);
    expect(describeCprLog(0x010b + p[0], arg0, arg1, "zh-CN").summary).toContain(expected);
    const english = describeCprLog(0x060b, arg0, arg1, "en");
    expect(english.summary).toContain("Optical");
    expect(english.summary).not.toMatch(/\p{Script=Han}/u);
  }
  expect(describeCprLog(0x060b, 0x0201, 0x1514, "zh-CN").summary).toContain("无效");
});
