import { useMemo } from "react";
import { Button, Image, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import type { ThemeMode } from "../../services/types";
import { setThemeMode } from "../../state/app-store";
import { useAppStore } from "../../state/use-app-store";
import "./settings.css";

const themes: Array<{ value: ThemeMode; label: string; icon: string }> = [
  { value: "light", label: "浅色", icon: "sun" },
  { value: "dark", label: "深色", icon: "moon" },
  { value: "system", label: "跟随系统", icon: "settings" },
];

const company = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
};

export default function SettingsPage() {
  const snapshot = useAppStore();
  const version = useMemo(() => {
    try {
      const info = wx.getAccountInfoSync();
      return info.miniProgram.version || "开发版";
    } catch {
      return "开发版";
    }
  }, []);

  function checkUpdates(): void {
    const manager = wx.getUpdateManager();
    manager.onCheckForUpdate((result) => {
      void Taro.showToast({
        title: result.hasUpdate ? "发现新版本，下载后将提示重启" : "当前已是最新版本",
        icon: "none",
        duration: 2600,
      });
    });
    manager.onUpdateReady(() => {
      void Taro.showModal({
        title: "更新已就绪",
        content: "新版本已经下载完成，是否立即重启应用？",
        success: (result) => {
          if (result.confirm) manager.applyUpdate();
        },
      });
    });
    manager.onUpdateFailed(() => {
      void Taro.showToast({ title: "新版本下载失败，请稍后重试", icon: "none" });
    });
  }

  return (
    <AppChrome page="settings">
      <ScrollView className="screen-scroll settings-scroll" scrollY>
        <Text className="settings-title">设置</Text>

        <View className="settings-section surface">
          <Text className="settings-section-title">主题</Text>
          <View className="theme-options">
            {themes.map((theme) => (
              <View
                key={theme.value}
                className={`theme-option ${snapshot.themeMode === theme.value ? "is-active" : ""}`}
                onClick={() => setThemeMode(theme.value)}
              >
                <Image src={`/assets/icons/${theme.icon}.svg`} mode="aspectFit" />
                <Text>{theme.label}</Text>
              </View>
            ))}
          </View>
        </View>

        <View className="settings-section surface">
          <View className="settings-row">
            <View>
              <Text className="settings-row-title">应用更新</Text>
              <Text className="settings-row-help">小程序版本由微信安全分发和更新</Text>
            </View>
            <Button className="ghost-button compact-button" onClick={checkUpdates}>
              <Image className="button-icon" src="/assets/icons/refresh.svg" mode="aspectFit" />
              <Text>检查更新</Text>
            </Button>
          </View>
        </View>

        <View className="about-card surface">
          <Image className="about-logo" src="/assets/logo.png" mode="aspectFit" />
          <Text className="about-title">通盛易达智联平台</Text>
          <Text className="about-version">v{version}</Text>
          <View className="contact-list">
            <ContactRow label="电话" value={company.phone} onClick={() => void Taro.makePhoneCall({ phoneNumber: company.phone })} />
            <ContactRow label="网站" value={company.website} onClick={() => void copy(company.website, "网站地址已复制")} />
            <ContactRow label="邮箱" value={company.email} onClick={() => void copy(company.email, "邮箱地址已复制")} />
          </View>
        </View>
      </ScrollView>
    </AppChrome>
  );
}

function ContactRow({ label, value, onClick }: { label: string; value: string; onClick: () => void }) {
  return (
    <View className="contact-row" onClick={onClick}>
      <Text className="contact-label">{label}</Text>
      <Text className="contact-value">{value}</Text>
    </View>
  );
}

async function copy(value: string, message: string): Promise<void> {
  await Taro.setClipboardData({ data: value });
  await Taro.showToast({ title: message, icon: "none" });
}
