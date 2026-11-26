import { Scroll, Text, View, signal } from "nsh";
import { Window } from "nsh/desktop";
import { AlarmNoticeList, DeviceHeader, MonitorMetric, OverviewDeviceRow } from "tsyd-smartlink/native";
import type { ThemeMode } from "../lib/types";
import type { Preferences } from "../preferences";
import { AppIcon, appIconAsset, type Tone } from "./AppIcon";
import { windowsChromeFillClass, windowsMicaBackdrop } from "./appearance";
import {
  Action,
  Badge,
  CheckOption,
  Choice,
  Copy,
  EmptyState,
  Field,
  Notice,
  ProgressBar,
  RadioChoices,
  Section,
  Segments,
  SignalBars,
  Toggle,
} from "./controls";

const allTones: readonly Tone[] = ["muted", "primary", "success", "warning", "destructive", "info"];

/** 组件展示窗口：在同一视图并排核对 TSX 控件与 Rust 原生组件在浅色、深色与各交互态下的视觉一致性。 */
export function UiGalleryWindow(props: {
  open: boolean;
  onClose: () => void;
  preferences: Preferences;
}) {
  const { locale } = props.preferences;
  const title = () => locale() === "zh-CN" ? "界面组件展示" : "UI Component Gallery";
  return <Window id="ui-gallery" open={props.open} title={title()}
    defaultSize={{ width: 980, height: 760 }} minSize={{ width: 640, height: 480 }} defaultPosition="center"
    backdrop={windowsMicaBackdrop}
    onOpenChange={event => { if (!event.open) props.onClose(); }}>
    <View class={`flex-1 ${windowsChromeFillClass(props.preferences.theme())}`}>
      <Scroll class="flex-1 bg-workspace" contentClass="p-6">
        <UiGallery preferences={props.preferences} />
      </Scroll>
    </View>
  </Window>;
}

export function UiGallery(props: { preferences: Preferences }) {
  const { locale } = props.preferences;
  const zh = () => locale() === "zh-CN";
  const sampleText = signal("TS-3003E");
  const sampleChoice = signal("wifi");
  const sampleRadio = signal("zh");
  const sampleToggle = signal(true);
  const sampleCheck = signal(true);
  const sampleSeg = signal<"monitor" | "device" | "logs">("monitor");
  const sampleTab = signal<"monitor" | "device" | "logs">("monitor");

  return <View class="w-full max-w-5xl self-center gap-6">
    <View class="flex-row flex-wrap items-center justify-between gap-3">
      <View class="gap-1">
        <Text class="text-xl font-semibold text-foreground" role="header">
          {zh() ? "界面组件与状态展示" : "UI Component & State Gallery"}
        </Text>
        <Copy text={zh() ? "TSX 控件与 Rust 原生组件并排对比，切换主题可即时检查明暗层次与悬停/按压态。" : "Side-by-side TSX and Rust controls across light/dark appearances and states."} />
      </View>
      <Segments label={zh() ? "主题预览" : "Appearance"}
        items={[
          { id: "system", label: zh() ? "跟随系统" : "System" },
          { id: "light", label: zh() ? "浅色" : "Light" },
          { id: "dark", label: zh() ? "深色" : "Dark" },
        ]}
        value={props.preferences.theme()}
        onChange={mode => props.preferences.selectTheme(mode as ThemeMode)} />
    </View>

    <Section title={zh() ? "按钮与状态（TSX Action）" : "Buttons & States (TSX Action)"}>
      <View class="flex-row flex-wrap items-center gap-2">
        <Action label="Primary" variant="primary" icon="plus" onPress={() => {}} />
        <Action label="Outline" variant="outline" icon="refresh" onPress={() => {}} />
        <Action label="Quiet" variant="quiet" icon="settings" onPress={() => {}} />
        <Action label="Danger" variant="danger" icon="trash" onPress={() => {}} />
        <Action label="Danger Outline" variant="danger-outline" icon="disconnect" onPress={() => {}} />
        <Action label="Small" variant="outline" size="sm" onPress={() => {}} />
        <Action label="Busy" variant="primary" busy onPress={() => {}} />
        <Action label="Disabled" variant="outline" disabled onPress={() => {}} />
        <Action label="Icon" icon="settings" iconOnly variant="quiet" onPress={() => {}} />
        <Action label="Icon Small" icon="trash" iconOnly size="sm" variant="danger" onPress={() => {}} />
      </View>
    </Section>

    <Section title={zh() ? "徽标与信号格（统一变体）" : "Badges & Signal Bars"}>
      <View class="gap-3">
        <View class="flex-row flex-wrap items-center gap-2">
          <Copy small text="Tinted:" />
          <Each of={allTones}>{tone => <Badge label={tone()} tone={tone()} variant="tinted" size="sm" />}</Each>
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <Copy small text="Neutral:" />
          <Each of={allTones}>{tone => <Badge label={tone()} tone={tone()} variant="neutral" size="sm" />}</Each>
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <Copy small text="Solid:" />
          <Each of={allTones}>{tone => <Badge label={tone()} tone={tone()} variant="solid" size="sm" />}</Each>
        </View>
        <View class="flex-row flex-wrap items-center gap-4">
          <Copy small text="Signal:" />
          <SignalBars level="strong" label="Strong" />
          <SignalBars level="medium" label="Medium" />
          <SignalBars level="weak" label="Weak" />
          <SignalBars level="unknown" label="Unknown" />
          <AppIcon name="check" size={16} tone="success" />
          <AppIcon name="bolt" size={16} tone="primary" />
        </View>
      </View>
    </Section>

    <Section title={zh() ? "表单控件与进度条" : "Form Controls & Progress"}>
      <View class="grid grid-cols-2 gap-4">
        <Field label={zh() ? "正常输入" : "Field"} value={sampleText()} onChange={sampleText.set} />
        <Field label={zh() ? "校验错误" : "Invalid field"} value={sampleText()} error onChange={sampleText.set} />
        <Choice label={zh() ? "选择器" : "Choice"} value={sampleChoice()}
          items={[
            { value: "bluetooth", title: "Bluetooth" },
            { value: "wifi", title: "Wi-Fi" },
            { value: "serial", title: "Serial" },
          ]}
          onChange={sampleChoice.set} />
        <View class="justify-end gap-2">
          <Toggle label={zh() ? "开关控件" : "Toggle switch"} checked={sampleToggle()} onChange={sampleToggle.set} />
          <RadioChoices label="Locale" value={sampleRadio()}
            items={[{ value: "zh", title: "简体中文" }, { value: "en", title: "English" }]}
            onChange={sampleRadio.set} />
        </View>
      </View>
      <CheckOption label={zh() ? "复选卡片" : "Check option"} hint={zh() ? "使用统一 SVG 勾选图标" : "Uses SVG check icon"}
        checked={sampleCheck()} onChange={sampleCheck.set} />
      <Segments label="Sections" value={sampleSeg()} onChange={sampleSeg.set}
        items={[
          { id: "monitor", label: zh() ? "实时监护" : "Monitor" },
          { id: "device", label: zh() ? "设备详情" : "Device" },
          { id: "logs", label: zh() ? "历史日志" : "Logs" },
        ]} />
      <View class="gap-3">
        <ProgressBar label={zh() ? "确定进度" : "Determinate"} secondaryLabel="64%" percent={64} />
        <ProgressBar label={zh() ? "未知进度" : "Indeterminate"} percent={null} />
      </View>
    </Section>

    <Section title={zh() ? "Rust 原生头部与监护读数" : "Rust Native Header & Monitor Readouts"}>
      <DeviceHeader alias="TS-3003E #01" model="TS-3003E" status={zh() ? "已连接" : "Connected"} connected
        batteryLabel="78%" batteryPercent={78} chargeState="charging" visible
        disconnectLabel={zh() ? "断开" : "Disconnect"} disconnectIcon={appIconAsset("disconnect")} disconnectDisabled={false}
        tabs={[
          { id: "monitor", label: zh() ? "实时监护" : "Monitor" },
          { id: "device", label: zh() ? "设备详情" : "Device" },
          { id: "logs", label: zh() ? "历史日志" : "Logs" },
        ]}
        activeTab={sampleTab()} onSelectTab={event => sampleTab.set(event.tab)} />
      <View class="flex-row gap-3">
        <MonitorMetric label={zh() ? "按压深度" : "Depth"} value="52.4" unit="mm" detail={zh() ? "目标 50 mm" : "Target 50 mm"} />
        <MonitorMetric label={zh() ? "按压频率" : "Rate"} value="108" unit="bpm" />
        <MonitorMetric label={zh() ? "未知遥测" : "Unknown"} value="--" unit="mmHg" />
      </View>
      <OverviewDeviceRow trusted title="TS-3003E #01" description="TSYD-CPR-001"
        icon={appIconAsset("cpr-device")} transportIcon={appIconAsset("bluetooth")}
        metadata={zh() ? "上次连接：刚刚" : "Last connected: Just now"}
        signalBars={2} signalLabel="Medium" status={zh() ? "在线" : "Online"} tone="info"
        primaryLabel={zh() ? "快速连接" : "Quick connect"} secondaryLabel={zh() ? "忘记" : "Forget"}
        secondaryIcon={appIconAsset("trash")} />
    </Section>

    <Section title={zh() ? "提示、报警叠卡与空状态" : "Notices, Alarms & Empty State"}>
      <View class="gap-2">
        <Notice message={zh() ? "一般信息提示样式" : "Informational notice"} tone="info" />
        <Notice message={zh() ? "警告提示表面与边框" : "Warning surface and border"} tone="warning" />
        <Notice message={zh() ? "错误提示表面与边框" : "Error surface and border"} tone="destructive" />
      </View>
      <AlarmNoticeList rows={[
        { key: "demo-1", severity: zh() ? "故障" : "Fault", deviceName: "TS-3003E #01", message: zh() ? "电池电量过低，请接通电源。" : "Low battery, connect power.", dismissLabel: null, error: true },
        { key: "demo-2", severity: zh() ? "警告" : "Warning", deviceName: "IS-100 #02", message: zh() ? "管路压力升高。" : "Line pressure rising.", dismissLabel: zh() ? "关闭" : "Dismiss", error: false },
      ]} />
      <EmptyState icon="devices" title={zh() ? "暂无连接设备" : "No connected devices"}
        description={zh() ? "使用上方按钮添加蓝牙或 Wi-Fi 设备。" : "Add a Bluetooth or Wi-Fi device to begin."}
        action={<Action label={zh() ? "添加设备" : "Add device"} icon="plus" variant="primary" onPress={() => {}} />} />
    </Section>
  </View>;
}
