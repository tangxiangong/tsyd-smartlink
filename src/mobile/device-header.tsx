import { Text, View } from "nsh";
import type { BatteryChargeState } from "../lib/types";
import type { Preferences } from "../preferences";
import { Action, Badge, Segments } from "../ui/controls";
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
          <Badge label={props.model} tone="info" />
          <If when={!props.connected}><Badge label={props.status} tone="warning" /></If>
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

function Battery(props: { label: string; percent: number | null; chargeState: BatteryChargeState | null }) {
  const fill = () => props.percent === null ? "bg-transparent" : props.percent <= 20 ? "bg-destructive"
    : props.percent <= 40 ? "bg-warning" : "bg-success";
  return <View class="flex-row items-center gap-1.5" accessible accessibilityLabel={props.label}>
    <View class="flex-row items-center">
      <View class="h-[17px] w-[32px] rounded-[5px] border-[1.5px] border-muted-foreground p-[2px]">
        <View class={`h-full rounded-[2px] ${fill()}`} style={{ width: `${props.percent ?? 0}%` }} />
      </View>
      <View class="ml-px h-[6px] w-[2px] rounded-r-sm bg-muted-foreground" />
    </View>
    <Text class="text-sm font-semibold tabular-nums text-foreground">
      {`${props.chargeState === "charging" ? "ϟ" : props.chargeState === "complete" ? "✓" : ""}${props.percent === null ? "--" : `${props.percent}%`}`}
    </Text>
  </View>;
}
