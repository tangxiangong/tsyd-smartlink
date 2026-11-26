import { Text, View } from "nsh";
import type { BatteryChargeState } from "../lib/types";
import type { Preferences } from "../preferences";
import { Action, Badge, Segments } from "../ui/controls";
import { AppIcon } from "../ui/AppIcon";
import { continuousCornerStyle, isIos } from "../ui/appearance";

type Tab = "monitor" | "device" | "logs";

/** 手机设备头部：别名与型号、电量、断开，以及监护 / 设备 / 日志页签；固定在内容上方。 */
export function MobileDeviceHeader(props: {
  alias: string; model: string; preferences: Preferences; status: string; connected: boolean;
  batteryLabel: string | null; batteryPercent: number | null; chargeState: BatteryChargeState | null;
  tabs: { id: Tab; label: string }[]; activeTab: Tab; onSelectTab: (tab: Tab) => void;
  disconnectLabel: string; disconnectBusy: boolean; disconnectDisabled: boolean; onDisconnect: () => void;
}) {
  const { t } = props.preferences;
  return <View class={`gap-3 rounded-(--radius-card) ${isIos ? "" : "border border-border"} bg-card px-4 pb-3 pt-4`}
    style={continuousCornerStyle}>
    <View class="flex-row items-center gap-3">
      <View class="min-w-0 flex-1 gap-1.5">
        <Text class="text-xl font-semibold text-foreground" role="header" style={{ numberOfLines: 1 }}>{props.alias}</Text>
        <View class="flex-row items-center gap-2">
          <Badge label={props.model} tone="muted" variant="tinted" size="sm" />
          <If when={!props.connected}><Badge label={props.status} tone="warning" variant="tinted" size="sm" /></If>
        </View>
      </View>
      <If when={props.batteryLabel}>{label =>
        <Battery label={label()} percent={props.batteryPercent} chargeState={props.chargeState} />}
      </If>
      <Action label={props.disconnectLabel} icon="disconnect" iconOnly variant="danger" busy={props.disconnectBusy}
        disabled={props.disconnectDisabled} onPress={props.onDisconnect} />
    </View>
    <If when={props.tabs.length > 0}>
      <Segments fill label={t("device.switcher")} items={props.tabs}
        value={props.activeTab} onChange={props.onSelectTab} />
    </If>
  </View>;
}

/** 电池指示：阈值（≤20% 故障 / ≤40% 警告 / 正常）与充电图标和桌面 Rust 保持一致。 */
function Battery(props: { label: string; percent: number | null; chargeState: BatteryChargeState | null }) {
  const fill = () => props.percent === null ? "bg-transparent" : props.percent <= 20 ? "bg-destructive"
    : props.percent <= 40 ? "bg-warning" : "bg-success";
  const charging = () => props.chargeState === "charging";
  const complete = () => props.chargeState === "complete";
  return <View class="flex-row items-center gap-1.5" accessible accessibilityLabel={props.label}>
    <View class="flex-row items-center" accessible={false}>
      <View class={`relative h-[18px] w-9 items-center justify-center overflow-hidden rounded-sm border-2 ${charging() ? "border-primary" : "border-muted-foreground"} bg-border`}>
        <View class={`absolute bottom-0 left-0 top-0 ${fill()}`} style={{ width: `${props.percent ?? 0}%` }} />
        <If when={charging()}>
          <AppIcon name="bolt" size={12} tone="primary-foreground" />
        </If>
        <If when={complete()}>
          <AppIcon name="check" size={12} tone="primary-foreground" />
        </If>
      </View>
      <View class={`ml-0.5 h-2 w-[3px] rounded-r-sm ${charging() ? "bg-primary" : "bg-muted-foreground"}`} />
    </View>
    <Text class="text-sm font-semibold tabular-nums text-foreground">
      {props.percent === null ? "--" : `${props.percent}%`}
    </Text>
  </View>;
}
