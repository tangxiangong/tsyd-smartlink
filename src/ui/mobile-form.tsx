import { Text, View, platform, type JSX } from "nsh";
import { Button, Input } from "nsh/base";
import { Switch } from "nsh/mobile";
import { touchTargetHeight } from "./controls";
import { AppIcon, type AppIconName } from "./AppIcon";

const ios = platform.os === "ios";

/** iOS 的分组列表没有描边（灰底上的白色圆角组）；Android 用描边卡片。 */
export const groupClass = `overflow-hidden rounded-(--radius-settings) bg-surface ${ios ? "" : "border border-border"}`;

/** 分隔线：iOS 从文字起点开始缩进，Android 通栏。 */
function Separator(props: { inset: number }) {
  return <View class="absolute right-0 top-0 h-px bg-border" style={{ left: ios ? props.inset : 0 }} accessible={false} />;
}

/** 分组标题：iOS 为小号灰字，Android 为 Material 列表小标题（主色）。 */
export function FormHeader(props: { title: string; action?: JSX.Element }) {
  return <View class="min-h-8 flex-row items-end justify-between gap-3 px-4">
    <Text class={ios ? "min-w-0 flex-1 pb-1 text-[13px] text-muted-foreground" : "min-w-0 flex-1 pb-1 text-sm font-medium text-primary"}
      role="header">{props.title}</Text>
    {props.action}
  </View>;
}

/**
 * 手机表单分组，沿用设置页的分组列表：iOS 为圆角分组 + 小号灰色组标题与脚注；
 * Android 组标题用主色。`fields` 分组在 Android 上不套卡片，输入框按 Material 描边样式单独排列。
 */
export function FormSection(props: {
  title?: string; footer?: string; action?: JSX.Element; fields?: boolean; children?: JSX.Element;
}) {
  const card = () => ios || !props.fields;
  return <View class="shrink-0 gap-2" role="group" accessibilityLabel={props.title}>
    <If when={props.title || props.action}>
      <FormHeader title={props.title ?? ""} action={props.action} />
    </If>
    <View class={card() ? groupClass : "gap-4"}>
      {props.children}
    </View>
    <If when={props.footer}>{footer =>
      <Text class="px-4 text-[13px] leading-[18px] text-muted-foreground">{footer()}</Text>}
    </If>
  </View>;
}

/** 分组里的文本输入：iOS 为“标签 + 输入”的单行；Android 为标签在上的描边输入框（48dp）。 */
export function FormInput(props: {
  label: string; value: string; onChange: (value: string) => void; separated?: boolean;
  placeholder?: string; masked?: boolean; numeric?: boolean; maxLength?: number; disabled?: boolean; autoFocus?: boolean;
  autoComplete?: "off" | "one-time-code"; returnKeyType?: "next" | "done" | "go"; onSubmit?: () => void;
  inputAccessoryViewID?: string;
  ref?: (ref: { focus(): void }) => void;
}) {
  const input = (inputClass: string) => <Input ref={props.ref} class={inputClass}
    accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder} disabled={props.disabled} readonly={props.disabled}
    masked={props.masked} keyboardType={props.numeric ? "number-pad" : "default"} autoComplete={props.autoComplete ?? "off"}
    autoCapitalize="none" autoCorrect={false} maxLength={props.maxLength} autoFocus={props.autoFocus}
    ios={{ inputAccessoryViewID: props.inputAccessoryViewID }}
    returnKeyType={props.returnKeyType} onChange={({ value }) => props.onChange(value)} onSubmit={() => props.onSubmit?.()} />;
  if (ios) {
    return <View class="min-h-11 flex-row items-center gap-3 px-4">
      <If when={props.separated}><Separator inset={16} /></If>
      <Text class="w-24 shrink-0 text-base text-foreground">{props.label}</Text>
      {input("h-11 min-w-0 flex-1 bg-transparent text-base text-foreground disabled:opacity-45")}
    </View>;
  }
  return <View class="min-w-0 gap-1.5">
    <Text class="text-[13px] font-medium text-muted-foreground">{props.label}</Text>
    {input("h-12 w-full rounded-(--radius-field) border border-input bg-surface px-3 text-base text-foreground focus:border-primary disabled:opacity-45")}
  </View>;
}

/** 分组里的开关行，使用系统开关。 */
export function FormSwitch(props: { label: string; checked: boolean; disabled?: boolean; separated?: boolean; onChange: (value: boolean) => void }) {
  return <View class={`flex-row items-center justify-between gap-4 px-4 ${ios ? "min-h-11 py-1.5" : "min-h-14 py-2"}`}>
    <If when={props.separated}><Separator inset={16} /></If>
    <Text class="min-w-0 flex-1 text-base text-foreground">{props.label}</Text>
    <Switch class={touchTargetHeight} accessibilityLabel={props.label} checked={props.checked} disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)} />
  </View>;
}

/** 可点击的列表行：图标、标题与副标题，尾部附件；iOS 进入下一层时带箭头。 */
export function ListRow(props: {
  icon: AppIconName; title: string; detail?: string; accessibilityLabel: string; separated?: boolean; disabled?: boolean;
  accessory?: JSX.Element; trailing?: JSX.Element; onPress: () => void;
}) {
  return <View class="flex-row items-center">
    <If when={props.separated}><Separator inset={68} /></If>
    <Button class={`min-h-16 min-w-0 flex-1 flex-row items-center gap-3 border border-transparent py-2 pl-4 ${props.trailing ? "pr-1" : "pr-4"} active:bg-muted disabled:opacity-45`}
      accessibilityLabel={props.accessibilityLabel} disabled={props.disabled} onPress={props.onPress}>
      <View class="size-10 shrink-0 items-center justify-center rounded-(--radius) bg-primary/10">
        <AppIcon name={props.icon} tone="primary" />
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-base text-foreground" style={{ numberOfLines: 1 }}>{props.title}</Text>
        <If when={props.detail}>{detail =>
          <Text class="text-[13px] text-muted-foreground" style={{ numberOfLines: 1 }}>{detail()}</Text>}
        </If>
      </View>
      {props.accessory}
      <If when={ios && !props.trailing}>
        <View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </If>
    </Button>
    <If when={props.trailing}>{trailing => <View class="shrink-0 pr-2">{trailing()}</View>}</If>
  </View>;
}

/** 单选行：iOS 为选中项尾部打勾，Android 为前置单选圆点（Material 单选列表）。 */
export function ChoiceRow(props: {
  title: string; detail?: string; selected: boolean; disabled?: boolean; separated?: boolean; warning?: boolean; onPress: () => void;
}) {
  return <View>
    <If when={props.separated}><Separator inset={ios ? 16 : 0} /></If>
    <Button class={`${ios ? "min-h-11" : "min-h-14"} flex-row items-center gap-4 border border-transparent px-4 py-2.5 active:bg-muted disabled:opacity-45`}
      role="radio" selected={props.selected} disabled={props.disabled}
      accessibilityLabel={props.detail ? `${props.title} · ${props.detail}` : props.title} onPress={props.onPress}>
      <If when={!ios}>
        <View class={`size-5 shrink-0 items-center justify-center rounded-full border-2 ${props.selected ? "border-primary" : "border-muted-foreground"}`}>
          <If when={props.selected}><View class="size-2.5 rounded-full bg-primary" /></If>
        </View>
      </If>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-base text-foreground">{props.title}</Text>
        <If when={props.detail}>{detail =>
          <Text class={`text-[13px] ${props.warning ? "text-warning" : "text-muted-foreground"}`}>{detail()}</Text>}
        </If>
      </View>
      <If when={ios && props.selected}><Text class="text-[17px] font-semibold text-primary" accessible={false}>✓</Text></If>
    </Button>
  </View>;
}

/** 只读的“名称 — 值”行（iOS 的 value1 样式；Android 为两行文字）。 */
export function ValueRow(props: { label: string; value: string; separated?: boolean }) {
  return <View class={`px-4 ${ios ? "min-h-11 flex-row items-center justify-between gap-4 py-2.5" : "min-h-16 justify-center gap-0.5 py-2"}`}
    accessible accessibilityLabel={`${props.label} · ${props.value}`}>
    <If when={props.separated}><Separator inset={16} /></If>
    <Text class="text-base text-foreground">{props.label}</Text>
    <Text class={`${ios ? "text-base" : "text-sm"} min-w-0 shrink text-muted-foreground`} style={{ numberOfLines: 1 }}>{props.value}</Text>
  </View>;
}
