import { injectionBatteryPercent } from "../../protocol/injection-protocol";
import { Text, View } from "@tarojs/components";
import { Button } from "../app-button/app-button";
import type { BatteryChargeState, DeviceSession } from "../../services/types";
import { AppIcon } from "../app-icon/app-icon";
import "./device-workspace-header.css";

export type DeviceWorkspaceTab = "monitor" | "device" | "logs";

type Props = {
  session: DeviceSession;
  activeTab: DeviceWorkspaceTab;
  disconnecting: boolean;
  showBattery?: boolean;
  showLogs?: boolean;
  modelName?: string;
  onSelectTab: (tab: DeviceWorkspaceTab) => void;
  onDisconnect: () => void;
};

export function DeviceWorkspaceHeader({
  session,
  activeTab,
  disconnecting,
  showBattery = true,
  showLogs = true,
  modelName,
  onSelectTab,
  onDisconnect,
}: Props) {
  const status = session.status;
  return (
    <View className="workspace-header surface">
      <View className="workspace-heading-row">
        <View className="workspace-title-group">
          <Text className="workspace-alias">{session.profile.alias}</Text>
          {modelName && <Text className="workspace-model badge badge-info">{modelName}</Text>}
        </View>
        <View className="workspace-tools">
          {showBattery && (
            <Battery
              percent={session.profile.profileId === 3 ? injectionBatteryPercent(session.injectionTelemetry) : status?.batteryPercent ?? null}
              chargeState={session.profile.profileId === 3 ? (["notCharging", "charging", "complete"] as const)[session.injectionTelemetry?.status?.chargeState ?? -1] ?? null : status?.chargeState ?? null}
            />
          )}
          <Button
            className="workspace-disconnect-button"
            size="mini"
            disabled={disconnecting}
            aria-label={disconnecting ? "正在断开" : "断开"}
            onClick={onDisconnect}
          >
            <View className="workspace-disconnect-visual">
              {disconnecting
                ? <AppIcon name="refresh" tone="error" className="workspace-inline-spinner" />
                : <AppIcon name="disconnect" tone="error" />}
            </View>
          </Button>
        </View>
      </View>
      <View className="workspace-tabs" role="tablist" aria-label="设备页面">
        {([
          ["monitor", "监护"],
          ["device", "设备"],
          ["logs", "日志"],
        ] as const).filter(([tab]) => showLogs || tab !== "logs").map(([tab, label]) => (
          <Button
            key={tab}
            className={`workspace-tab ${activeTab === tab ? "workspace-tab-active" : ""}`}
            aria-label={label}
            aria-selected={activeTab === tab}
            onClick={() => onSelectTab(tab)}
          >
            {label}
          </Button>
        ))}
      </View>
    </View>
  );
}

function Battery({
  percent,
  chargeState,
}: {
  percent: number | null;
  chargeState: BatteryChargeState | null;
}) {
  const charging = chargeState === "charging";
  const complete = chargeState === "complete";
  const normalizedPercent = percent === null
    ? 0
    : Math.min(100, Math.max(0, Math.round(percent)));
  const fillTone = percent === null
    ? "unknown"
    : normalizedPercent <= 20
      ? "low"
      : normalizedPercent <= 40
        ? "medium"
        : "good";
  return (
    <View
      className={`battery ${charging ? "battery-charging" : ""}`}
      aria-label={batteryLabel(percent, chargeState)}
    >
      <View className="battery-shell">
        <View
          className={`battery-fill battery-fill-${fillTone}`}
          style={{ width: `${normalizedPercent}%` }}
        />
        {(charging || complete) && (
          <Text className={`battery-state-mark ${complete ? "battery-state-complete" : ""}`}>
            {complete ? "✓" : "ϟ"}
          </Text>
        )}
      </View>
      <Text className="battery-reading">{percent === null ? "--" : `${normalizedPercent}%`}</Text>
    </View>
  );
}

function batteryLabel(
  percent: number | null,
  chargeState: BatteryChargeState | null,
): string {
  const reading = percent === null ? "电池电量未知" : `电池电量 ${Math.round(percent)}%`;
  if (chargeState === "charging") return `正在充电，${reading}`;
  if (chargeState === "complete") return `充电已完成，${reading}`;
  return reading;
}
