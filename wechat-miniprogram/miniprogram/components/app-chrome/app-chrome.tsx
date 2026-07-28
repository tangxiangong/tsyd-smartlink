import type { PropsWithChildren } from "react";
import { Image, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { getAlarmCount } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./app-chrome.css";

export type AppPage = "overview" | "device" | "logs" | "settings";

const pages: Array<{ key: AppPage; label: string; icon: string; url: string }> = [
  { key: "overview", label: "设备", icon: "link", url: "/pages/overview/overview" },
  { key: "device", label: "监护", icon: "activity", url: "/pages/device/device" },
  { key: "logs", label: "日志", icon: "clipboard-list", url: "/pages/logs/logs" },
  { key: "settings", label: "设置", icon: "settings", url: "/pages/settings/settings" },
];

export function AppChrome({ page, children }: PropsWithChildren<{ page: AppPage }>) {
  const snapshot = useAppStore();
  const connected = snapshot.sessions.filter((session) => session.connectionState === "connected").length;
  const alarms = snapshot.sessions.reduce((count, session) => count + getAlarmCount(session), 0);
  const systemDark = snapshot.themeMode === "system" && getSystemTheme() === "dark";
  const dark = snapshot.themeMode === "dark" || systemDark;

  function navigate(target: (typeof pages)[number]): void {
    if (target.key === page) return;
    void Taro.redirectTo({ url: target.url });
  }

  return (
    <View className={`app-frame ${dark ? "theme-dark" : ""}`}>
      <View className="topbar">
        <View className="topbar-brand" onClick={() => navigate(pages[0])}>
          <Image className="topbar-logo" src="/assets/logo.png" mode="aspectFit" />
          <Text className="topbar-title">通盛易达智联平台</Text>
        </View>
        <View className="topbar-status">
          <Text className={`badge ${connected > 0 ? "badge-success" : "badge-muted"}`}>
            在线 {connected}
          </Text>
          {alarms > 0 && <Text className="badge badge-error">报警 {alarms}</Text>}
        </View>
      </View>

      <View className="app-content">{children}</View>

      <View className="bottom-nav">
        {pages.map((target) => (
          <View
            key={target.key}
            className={`bottom-nav-item ${page === target.key ? "is-active" : ""}`}
            onClick={() => navigate(target)}
          >
            <Image className="bottom-nav-icon" src={`/assets/icons/${target.icon}.svg`} mode="aspectFit" />
            <Text className="bottom-nav-label">{target.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function getSystemTheme(): "light" | "dark" {
  try {
    return wx.getAppBaseInfo().theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
