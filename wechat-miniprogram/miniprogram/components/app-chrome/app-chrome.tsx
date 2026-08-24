import { useEffect, useState, type PropsWithChildren } from "react";
import { Button, Image, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppIcon } from "../app-icon/app-icon";
import { LogExportOverlay } from "../log-export-overlay/log-export-overlay";
import { AppThemeContext } from "./theme-context";
import "./app-chrome.css";

export type AppPage = "overview" | "device" | "logs" | "settings";

const pageTitles: Record<AppPage, string> = {
  overview: "通盛易达智联平台",
  device: "设备监护",
  logs: "设备日志",
  settings: "关于",
};

export function AppChrome({ children, page }: PropsWithChildren<{ page: AppPage }>) {
  const [dark, setDark] = useState(getSystemTheme() === "dark");

  useEffect(() => {
    const listener: WechatMiniprogram.OnThemeChangeCallback = ({ theme }) => setDark(theme === "dark");
    wx.onThemeChange(listener);
    return () => wx.offThemeChange(listener);
  }, []);

  function navigate(url: string): void {
    void Taro.redirectTo({ url });
  }

  function goBack(): void {
    void Taro.navigateBack({
      delta: 1,
      fail: () => navigate("/pages/overview/overview"),
    });
  }

  return (
    <AppThemeContext.Provider value={dark}>
    <View className={`app-frame ${dark ? "theme-dark" : ""}`}>
      <View className="topbar">
        {page === "overview" ? (
          <View className="topbar-brand" onClick={() => navigate("/pages/overview/overview")}>
            <Image className="topbar-logo" src="/assets/logo.png" mode="aspectFit" />
            <Text className="topbar-title">{pageTitles[page]}</Text>
          </View>
        ) : (
          <View className="topbar-page">
            <Button className="topbar-back" aria-label="返回" onClick={goBack}>
              <AppIcon name="chevron-left" tone="content" />
            </Button>
            <Text className="topbar-page-title">{pageTitles[page]}</Text>
          </View>
        )}
      </View>

      <View className="app-content">{children}</View>
    </View>
    <LogExportOverlay />
    </AppThemeContext.Provider>
  );
}

function getSystemTheme(): "light" | "dark" {
  try {
    return wx.getAppBaseInfo().theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
