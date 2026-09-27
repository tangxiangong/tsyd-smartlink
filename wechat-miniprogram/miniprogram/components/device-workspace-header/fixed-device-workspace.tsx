import type { ReactNode } from "react";
import { ScrollView, View } from "@tarojs/components";
import "./fixed-device-workspace.css";

export function FixedDeviceWorkspace({ header, children, className = "", scrollIntoView }: {
  header?: ReactNode;
  children: ReactNode;
  className?: string;
  scrollIntoView?: string;
}) {
  return (
    <View className="fixed-device-workspace">
      {header && <View className="fixed-device-header">{header}</View>}
      <ScrollView className="screen-scroll fixed-device-scroll" scrollY scrollIntoView={scrollIntoView}>
        <View className={`screen-scroll-content ${className}`}>{children}</View>
      </ScrollView>
    </View>
  );
}
