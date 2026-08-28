import { useEffect, useState, type PropsWithChildren } from "react";
import { Button, Image, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { clearSessionNotice, setActiveSession } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import { deviceTypeIcon, identifyDevice } from "../../services/device-identification";
import { AppIcon } from "../app-icon/app-icon";
import { LogExportOverlay } from "../log-export-overlay/log-export-overlay";
import { AppThemeContext } from "./theme-context";
import "./app-chrome.css";

export type AppPage = "overview" | "device" | "logs" | "settings";

const pageTitles: Record<AppPage, string> = {
  overview: "通盛易达智联平台",
  device: "设备监护",
  logs: "日志",
  settings: "关于",
};

export function AppChrome({ children, page }: PropsWithChildren<{ page: AppPage }>) {
  const snapshot = useAppStore();
  const [systemTheme, setSystemTheme] = useState(getSystemTheme);
  const dark = systemTheme === "dark";
  const activeSessionId = snapshot.activeSessionId;
  const deviceRailContentWidth = 122 + snapshot.sessions.length * 96;
  const deviceRailViewportWidth = Math.min(718, deviceRailContentWidth);

  useEffect(() => {
    const listener: WechatMiniprogram.OnThemeChangeCallback = ({ theme }) => setSystemTheme(theme === "dark" ? "dark" : "light");
    wx.onThemeChange(listener);
    return () => wx.offThemeChange(listener);
  }, []);

  useEffect(() => {
    if (!snapshot.sessionNotice) return;
    const timer = setTimeout(clearSessionNotice, 4_000);
    return () => clearTimeout(timer);
  }, [snapshot.sessionNotice]);

  function navigate(url: string): void {
    void Taro.redirectTo({ url });
  }

  function goBack(): void {
    if (page === "device" || page === "settings" || page === "logs") {
      navigate("/pages/overview/overview");
      return;
    }
    void Taro.navigateBack({
      delta: 1,
      fail: () => navigate("/pages/overview/overview"),
    });
  }

  function openSession(sessionId: string): void {
    setActiveSession(sessionId);
    navigate("/pages/device/device");
  }

  return (
    <AppThemeContext.Provider value={dark}>
    <View className={`app-frame ${dark ? "theme-dark" : ""} ${snapshot.sessionNotice ? "has-session-notice" : ""}`}>
      <View className="topbar">
        {page === "overview" ? (
          <View className="topbar-brand" role="button" aria-label="返回设备总览" onClick={() => navigate("/pages/overview/overview")}>
            <Image className="topbar-logo" src="/assets/logo.png" mode="aspectFit" />
            <Text className="topbar-title">通盛易达智联平台</Text>
          </View>
        ) : (
        <View className="topbar-context">
          <Button className="topbar-back" size="mini" aria-label="返回" onClick={goBack}>
            <AppIcon name="chevron-left" tone="content" />
          </Button>
          <Text className="topbar-page-title">{pageTitles[page]}</Text>
        </View>
        )}
      </View>

      {snapshot.sessionNotice && (
        <View className="chrome-session-notice" role="status">
          <Text>{snapshot.sessionNotice}</Text>
        </View>
      )}

      <View className={`app-content ${snapshot.sessions.length > 0 ? "app-content-with-rail" : ""}`}>{children}</View>

      {snapshot.sessions.length > 0 && (
        <ScrollView
          className="device-tab-rail"
          style={{ width: `${deviceRailViewportWidth}rpx` }}
          scrollX
          enhanced
          showScrollbar={false}
          aria-label="设备切换"
        >
          <View
            className="device-tab-rail-inner"
            style={{ width: `${deviceRailContentWidth}rpx` }}
          >
            <Button
              className="device-tab-button device-tab-home"
              size="mini"
              aria-label="设备"
              aria-selected={page === "overview"}
              onClick={() => navigate("/pages/overview/overview")}
            >
              <View className={`device-tab-surface ${page === "overview" ? "device-tab-active" : ""}`}>
                <AppIcon name="devices" tone={page === "overview" ? "on-primary" : "muted"} />
              </View>
            </Button>
            <View className="device-tab-divider" />
            <View className="device-tab-devices">
              {snapshot.sessions.map((session, index) => {
                const selected = page !== "overview" && activeSessionId === session.profile.sessionId;
                const runState = session.infusionTelemetry?.runState ?? session.status?.state;
                const fault = runState === "fault";
                const online = session.connectionState === "connected";
                const label = session.profile.productNumber || session.profile.alias || `设备 ${index + 1}`;
                return (
                  <Button
                    className="device-tab-button"
                    size="mini"
                    key={session.profile.sessionId}
                    aria-label={`${index + 1}，${label}`}
                    aria-selected={selected}
                    onClick={() => openSession(session.profile.sessionId)}
                  >
                    <View className={`device-tab-surface ${selected ? "device-tab-selected" : ""}`}>
                      <Text className="device-tab-index">{index + 1}</Text>
                      <AppIcon
                        name={deviceTypeIcon(identifyDevice(
                          session.profile.advertisedName,
                          session.profile.profileId,
                        ).type)}
                        tone={selected ? "primary" : "muted"}
                      />
                      <View className={`device-tab-state ${fault ? "device-tab-fault" : online ? "device-tab-online" : "device-tab-offline"}`} />
                    </View>
                  </Button>
                );
              })}
            </View>
          </View>
        </ScrollView>
      )}
      <LogExportOverlay />
    </View>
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
