import { describe, expect, test } from "bun:test";
import { dictionaries, localeLabels, normalizeLocale, resolveLocalizedText, setPhoneHost, translate } from "../src/lib/i18n";

describe("i18n", () => {
  test("normalizes supported and browser-style locale tags", () => {
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("fr-FR")).toBe("zh-CN");
  });

  test("translates keys with interpolation", () => {
    expect(translate("en", "connection.bluetoothFound", { count: 3 })).toBe("Found 3 Bluetooth devices");
    expect(translate("zh-CN", "connection.bluetoothFound", { count: 3 })).toBe("发现 3 台蓝牙设备");
  });

  test("localizes the SmartLink brand for Chinese", () => {
    expect(translate("zh-CN", "app.name")).toBe("通盛易达智联平台");
    expect(translate("zh-CN", "app.shortName")).toBe("通盛易达智联平台");
    expect(translate("zh-CN", "app.title")).toBe("通盛易达智联平台");
    expect(translate("en", "app.name")).toBe("TSYD SmartLink");
    expect(translate("en", "app.shortName")).toBe("SmartLink");
    expect(translate("en", "app.title")).toBe("TSYD SmartLink");
  });

  test("refers to the phone instead of the computer on mobile hosts", () => {
    setPhoneHost(true);
    try {
      expect(translate("zh-CN", "connection.currentWifi")).toBe("当前手机网络");
      expect(translate("en", "connection.emptyHint")).toBe("Make sure the device is on and near this phone, then scan again.");
      expect(resolveLocalizedText("zh-CN", "未检测到电脑当前连接的 WiFi")).toBe("未检测到手机当前连接的 Wi-Fi");
    } finally {
      setPhoneHost(false);
    }
    expect(translate("zh-CN", "connection.currentWifi")).toBe("当前电脑网络");
  });

  test("keeps the locale label list and dictionaries in sync", () => {
    expect(Object.keys(localeLabels).sort()).toEqual(Object.keys(dictionaries).sort());
    expect(Object.keys(dictionaries.en).sort()).toEqual(Object.keys(dictionaries["zh-CN"]).sort());
  });

  test("uses the standard Wi-Fi spelling in every UI translation", () => {
    for (const dictionary of Object.values(dictionaries)) {
      expect(Object.values(dictionary).some((text) => text.includes("WiFi"))).toBe(false);
    }
  });

  test("localizes about contact labels", () => {
    expect(translate("zh-CN", "about.phone")).toBe("电话");
    expect(translate("zh-CN", "about.website")).toBe("官网");
    expect(translate("zh-CN", "about.email")).toBe("邮箱");
    expect(translate("en", "about.phone")).toBe("Phone");
  });

  test("formats the About version and keeps the official company name", () => {
    expect(translate("zh-CN", "about.version", { version: "1.2.3" })).toBe("版本 1.2.3");
    expect(translate("en", "about.version", { version: "1.2.3" })).toBe("Version 1.2.3");
    expect(translate("zh-CN", "about.company")).toBe("通盛易达");
    expect(translate("en", "about.company")).toBe("通盛易达");
  });

  test("distinguishes connected devices from discoverable trusted devices", () => {
    expect(translate("zh-CN", "status.deviceOnline", { count: 1 })).toBe("1 台已连接");
    expect(translate("zh-CN", "overview.presence.connected")).toBe("已连接");
    expect(translate("zh-CN", "overview.presence.online")).toBe("可连接");
    expect(translate("en", "overview.presence.online")).toBe("Available");
  });

  test("reports disconnect progress and failures in the selected language", () => {
    expect(translate("zh-CN", "device.disconnecting")).toBe("正在断开…");
    expect(translate("en", "device.disconnectFailed", { message: "seq=7" })).toBe(
      "Could not disconnect the device. Try again.",
    );
  });

  test("keeps log progress user-facing without exposing paging or batching internals", () => {
    expect(translate("zh-CN", "logs.historyPageQuerying", { page: 2 })).toBe("正在查询第 2 页");
    expect(translate("en", "logs.historyPageQuerying", { page: 2 })).toBe("Querying page 2");
    expect(translate("zh-CN", "logs.exportStreaming", { percent: 45, matched: 18 })).toBe(
      "日志导出进度 45% · 已导出 18 条",
    );
    expect(translate("en", "logs.exportStreaming", { percent: 45, matched: 18 })).toBe(
      "Log export 45% · 18 exported",
    );
    expect(translate("zh-CN", "logs.exportEta", { time: "2 分钟" })).toBe("预计剩余 2 分钟");
    expect(translate("en", "logs.exportInterrupted")).toBe(
      "Connection lost. Reconnect, then resume manually.",
    );
  });

  test("resolves app-owned messages and standardizes raw Wi-Fi terminology", () => {
    const appOwnedMessage = { key: "logs.exportNoRecords" } as const;

    expect(resolveLocalizedText("zh-CN", appOwnedMessage)).toBe("没有可导出的记录");
    expect(resolveLocalizedText("en", appOwnedMessage)).toBe("No records to export");
    expect(resolveLocalizedText("en", "adapter timeout")).toBe("adapter timeout");
    expect(resolveLocalizedText("zh-CN", "设备 WiFi 已关闭")).toBe("设备 Wi-Fi 已关闭");
  });
});
