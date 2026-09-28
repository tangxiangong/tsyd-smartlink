import { Text, View } from "@tarojs/components";
import { AppIcon } from "../app-icon/app-icon";
import type { DeviceSession } from "../../services/types";

export function DeviceVersionInfo({ session, modelName }: { session: DeviceSession; modelName: string }) {
  const fields = [
    ["型号", modelName],
    ["设备固件版本", formatVersion(session.profile.firmware)],
    ["通信协议", formatVersion(session.profile.protocolVersion)],
    ["连接方式", session.profile.transport === "wifi" ? "Wi-Fi" : "蓝牙"],
    ["设备编号", session.profile.productNumber ?? "未编号"],
  ];
  return (
    <View className="device-panel surface version-panel">
      <View className="version-panel-header">
        <View className="version-panel-heading">
          <View className="version-panel-icon"><AppIcon name="info" tone="primary" /></View>
          <Text className="version-panel-title">连接设备版本</Text>
        </View>
        <Text className="version-panel-name">{session.profile.advertisedName || session.profile.alias}</Text>
      </View>
      <View className="version-list">
        {fields.map(([label, value], index) => <View key={label} className={`version-item ${index < 4 ? "is-bordered" : ""} ${index % 2 === 0 ? "is-left-column" : ""}`}><Text className="version-label">{label}</Text><Text className="version-value">{value}</Text></View>)}
      </View>
    </View>
  );
}

function formatVersion(value: string | number | null | undefined): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) return "--";
  return /^v/i.test(normalized) ? `V${normalized.slice(1)}` : `V${normalized}`;
}
