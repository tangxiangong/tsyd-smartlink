import { Image, ScrollView, Text, View } from "@tarojs/components";
import { AppChrome } from "../../components/app-chrome/app-chrome";
import "./settings.css";

const company = {
  phone: "4006-373-006",
  website: "https://tsydmed.com/",
  email: "tsydmed@126.com",
};

export default function SettingsPage() {
  return (
    <AppChrome page="settings">
      <ScrollView className="screen-scroll settings-scroll" scrollY>
        <View className="screen-scroll-content">
        <View className="about-card surface">
          <View className="about-heading">
            <Image className="about-logo" src="/assets/logo.png" mode="aspectFit" />
            <View className="about-copy">
              <Text className="about-title">通盛易达智联平台</Text>
              <Text className="about-version">v{__APP_VERSION__}</Text>
            </View>
          </View>
          <View className="contact-list">
            <ContactRow label="电话" value={company.phone} />
            <ContactRow label="官网" value={company.website} />
            <ContactRow label="邮箱" value={company.email} />
          </View>
        </View>
        </View>
      </ScrollView>
    </AppChrome>
  );
}

function ContactRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="contact-row">
      <Text className="contact-label">{label}</Text>
      <Text className="contact-value">{value}</Text>
    </View>
  );
}
