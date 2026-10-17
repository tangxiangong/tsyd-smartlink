import { PageVisibilityContext } from "./page-visibility";
import { navigateApp, goBack } from "../../services/navigation";
import { useEffect, useState, type PropsWithChildren } from "react";
import { Image, ScrollView, Text, View } from "@tarojs/components";
import { Button } from "../app-button/app-button";
import Taro, { useDidHide, useDidShow } from "@tarojs/taro";
import { clearSessionNotice, setActiveSession } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import { deviceTypeIcon, identifyDevice } from "../../services/device-identification";
import { AppIcon } from "../app-icon/app-icon";
import { LogExportOverlay } from "../log-export-overlay/log-export-overlay";
import { AppThemeContext } from "./theme-context";
import { mobilePlatform, navigationMetrics } from "./mobile-platform";
import "./app-chrome.css";
import "./native-mobile.css";
import "./materials.css";

export type AppPage = "overview" | "device" | "logs" | "settings";

const pageTitles: Record<AppPage, string> = {
  overview: "通盛易达智联平台",
  device: "设备监护",
  logs: "日志",
  settings: "关于",
};

export function AppChrome({ children, page }: PropsWithChildren<{ page: AppPage }>) {
  const snapshot = useAppStore();
  const [visible, setVisible] = useState(true);
  const [deviceListOpen, setDeviceListOpen] = useState(false);
  useDidShow(() => setVisible(true));
  useDidHide(() => {
    setVisible(false);
    setDeviceListOpen(false);
  });
  const [layout, setLayout] = useState(readMobileLayout);
  const [systemTheme, setSystemTheme] = useState(getSystemTheme);
  const dark = systemTheme === "dark";
  const activeSessionId = snapshot.activeSessionId;
  const activeDeviceIndex = snapshot.sessions.findIndex((session) => session.profile.sessionId === activeSessionId);
  const activeDevice = snapshot.sessions[activeDeviceIndex];
  const activeDeviceLabel = activeDevice
    ? activeDevice.profile.alias || activeDevice.profile.productNumber || `设备 ${activeDeviceIndex + 1}`
    : "设备列表";

  useEffect(() => {
    if (snapshot.sessions.length === 0) setDeviceListOpen(false);
  }, [snapshot.sessions.length]);

  useEffect(() => {
    const updateLayout = () => setLayout(readMobileLayout());
    wx.onWindowResize(updateLayout);
    return () => wx.offWindowResize(updateLayout);
  }, []);

  useEffect(() => {
    void Taro.setNavigationBarColor({
      frontColor: dark ? "#ffffff" : "#000000",
      backgroundColor: dark ? "#1c1c1e" : "#f2f2f7",
    }).catch(() => undefined);
  }, [dark]);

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
    setDeviceListOpen(false);
    void navigateApp(url);
  }

  function openSession(sessionId: string): void {
    setDeviceListOpen(false);
    void navigateApp("/workspace/device/device", () => setActiveSession(sessionId));
  }

  return (
    <PageVisibilityContext.Provider value={visible}>
    <AppThemeContext.Provider value={dark}>
    <View className={`app-frame platform-${layout.platform} ${layout.windowWidth <= 340 ? "compact-window" : ""} ${dark ? "theme-dark" : ""} ${snapshot.sessionNotice ? "has-session-notice" : ""}`}>
      <View className="topbar" style={{ paddingTop: `${layout.statusBarHeight}px` }}>
        {page === "overview" ? (
          <View className="topbar-brand" style={{ minHeight: `${layout.navigationHeight}px`, paddingRight: `${layout.capsuleInset}px` }} role="button" aria-label="返回设备总览" onClick={() => navigate("/pages/overview/overview")}>
            <Image className="topbar-logo" src="/assets/logo.png" mode="aspectFit" />
            <Text className="topbar-title">通盛易达智联平台</Text>
          </View>
        ) : (
        <View className="topbar-context" style={{ minHeight: `${layout.navigationHeight}px`, paddingRight: `${layout.capsuleInset}px`, paddingLeft: layout.platform === "android" ? "56px" : `${layout.capsuleInset}px` }}>
          <Button className="topbar-back" size="mini" aria-label="返回" onClick={() => void goBack(page)}>
            <AppIcon name={layout.platform === "android" ? "arrow" : "chevron-left"} tone="content" />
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
        <View className="device-tab-rail" aria-label="设备切换">
          <View className="device-tab-rail-inner" role="group">
            <Button
              id="switcher-home"
              className="device-tab-button device-tab-home"
              size="mini"
              aria-label="设备"
              aria-selected={page === "overview"}
              onClick={() => navigate("/pages/overview/overview")}
            >
              <View className={`device-tab-surface ${page === "overview" ? "device-tab-active" : ""}`}>
                <AppIcon name="devices" tone={page === "overview" ? "primary" : "muted"} />
              </View>
            </Button>
            <View className="device-tab-divider" />
            <Button
              className="device-tab-button device-tab-list-trigger"
              size="mini"
              aria-label={`${activeDeviceLabel}，打开设备列表，共 ${snapshot.sessions.length} 台`}
              aria-expanded={deviceListOpen}
              onClick={() => setDeviceListOpen(true)}
            >
              <View className="device-tab-current">
                <View className="device-tab-surface">
                  <AppIcon
                    name={activeDevice ? deviceTypeIcon(identifyDevice(
                      activeDevice.profile.advertisedName,
                      activeDevice.profile.profileId,
                    ).type) : "devices"}
                    tone="primary"
                  />
                </View>
                <Text className="device-tab-name">{activeDeviceLabel}</Text>
              </View>
              <Text className="device-tab-count">{snapshot.sessions.length} 台</Text>
              <AppIcon name="chevron-left" tone="muted" className="device-tab-list-chevron" />
            </Button>
          </View>
        </View>
      )}

      {deviceListOpen && snapshot.sessions.length > 0 && (
        <View className="device-list-backdrop" role="presentation" catchMove onClick={() => setDeviceListOpen(false)}>
          <View className="device-list-panel" role="dialog" aria-modal="true" aria-label="设备列表" onClick={(event) => event.stopPropagation()}>
            <View className="device-list-heading">
              <Text className="device-list-title">设备列表</Text>
              <Text className="device-list-count">{snapshot.sessions.length} 台设备</Text>
              <Button className="device-list-close" aria-label="关闭设备列表" onClick={() => setDeviceListOpen(false)}>
                <AppIcon name="close" tone="content" />
              </Button>
            </View>
            <ScrollView
              className="device-list-scroll"
              style={{ height: `${Math.min(snapshot.sessions.length * 80, layout.windowHeight * 0.6)}px` }}
              scrollY
              enhanced
              showScrollbar={false}
            >
              {snapshot.sessions.map((session, index) => {
                const selected = page !== "overview" && activeSessionId === session.profile.sessionId;
                const runState = session.infusionTelemetry?.runState ?? session.status?.state;
                const fault = runState === "fault";
                const online = session.connectionState === "connected";
                const label = session.profile.alias || session.profile.productNumber || `设备 ${index + 1}`;
                const stateLabel = fault ? "故障" : online ? "已连接" : "已断开";
                return (
                  <Button
                    className={`device-tab-button device-list-row ${selected ? "device-list-row-selected" : ""}`}
                    size="mini"
                    key={session.profile.sessionId}
                    aria-label={`${index + 1}，${label}，${stateLabel}${selected ? "，当前设备" : ""}`}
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
                        tone={fault ? "error" : online ? "primary" : "muted"}
                      />
                      <View className={`device-tab-state ${fault ? "device-tab-fault" : online ? "device-tab-online" : "device-tab-offline"}`} />
                    </View>
                    <View className="device-list-copy">
                      <Text className="device-tab-name">{label}</Text>
                      <Text className={`device-list-status ${fault ? "device-list-status-fault" : ""}`}>{stateLabel}</Text>
                    </View>
                    {selected && <Text className="device-list-current">当前设备</Text>}
                  </Button>
                );
              })}
            </ScrollView>
          </View>
        </View>
      )}
      <LogExportOverlay />
    </View>
    </AppThemeContext.Provider>
    </PageVisibilityContext.Provider>
  );
}

function getSystemTheme(): "light" | "dark" {
  try {
    return wx.getAppBaseInfo().theme === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readMobileLayout() {
  let platform: ReturnType<typeof mobilePlatform> = "other";
  try {
    const device = wx.getDeviceInfo();
    platform = mobilePlatform(device.platform, device.system);
  } catch { /* DevTools may not expose device information. */ }
  try {
    const info = wx.getWindowInfo();
    let capsule: WechatMiniprogram.ClientRect | undefined;
    try { capsule = wx.getMenuButtonBoundingClientRect(); } catch { /* Use safe fallback geometry. */ }
    return { platform, windowWidth: info.windowWidth, windowHeight: info.windowHeight, ...navigationMetrics(platform, info.windowWidth, info.statusBarHeight, capsule) };
  } catch {
    return { platform, windowWidth: 375, windowHeight: 667, ...navigationMetrics(platform, 375, 20) };
  }
}
