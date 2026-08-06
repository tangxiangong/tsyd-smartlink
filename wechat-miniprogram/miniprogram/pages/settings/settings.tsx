import { useMemo } from "react";
import { Image, ScrollView, Text, View } from "@tarojs/components";
import Taro from "@tarojs/taro";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import "./settings.css";

const company = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
};

export default function SettingsPage() {
  const version = useMemo(() => {
    try {
      return wx.getAccountInfoSync().miniProgram.version || "开发版";
    } catch {
      return "开发版";
    }
  }, []);

  return (
    <AppChrome page="settings">
      <ScrollView className="screen-scroll settings-scroll" scrollY>
        <View className="about-card surface">
          <View className="about-heading">
            <Image className="about-logo" src="/assets/logo.png" mode="aspectFit" />
            <View className="about-copy">
              <Text className="about-title">通盛易达智联平台</Text>
              <Text className="about-version">版本 {version}</Text>
            </View>
          </View>
          <View className="contact-list">
            <ContactRow label="电话" value={company.phone} onClick={() => void Taro.makePhoneCall({ phoneNumber: company.phone })} />
            <ContactRow label="官网" value={company.website} onClick={() => void copy(company.website, "官网地址已复制")} />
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
