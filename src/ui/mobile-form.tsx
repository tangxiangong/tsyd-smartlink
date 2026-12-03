import { Text, View, type JSX } from "nsh";
import { Button, Input } from "nsh/base";
import { Switch } from "nsh-system-controls";
import { touchTargetHeight } from "./controls";
import { androidRipple, continuousCornerStyle, isAndroid, isIos } from "./appearance";
import { AppIcon, type AppIconName, type Tone } from "./AppIcon";
import { transitionColorsFast } from "./motion";

const ios = isIos;
const primaryText = "text-(length:--text-body)";
const footnoteText = "text-(length:--text-footnote)";
const rowPress = `active:bg-muted disabled:opacity-45 ${transitionColorsFast}`;

/** iOS 的分组列表没有描边（灰底上的白色圆角组）；Android 用描边卡片。 */
export const groupClass = `overflow-hidden rounded-(--radius-settings) bg-card ${ios ? "" : "border border-border"}`;

/** 分隔线：iOS 从文字起点开始缩进，Android 通栏。 */
function Separator(props: { inset: number }) {
  return <View class="absolute right-0 top-0 h-px bg-border" style={{ left: ios ? props.inset : 0 }} accessible={false} />;
}

/** 分组标题：iOS 为小号灰字，Android 为 Material 列表小标题（主色）。 */
export function FormHeader(props: { title: string; action?: JSX.Element }) {
  return <View class="min-h-8 flex-row items-end justify-between gap-3 px-4">
    <Text class={ios ? `min-w-0 flex-1 pb-1 ${footnoteText} font-medium text-muted-foreground` : "min-w-0 flex-1 pb-1 text-sm font-medium text-primary"}
      role="header">{props.title}</Text>
    {props.action}
  </View>;
}

/**
 * 手机表单分组，沿用设置页的分组列表：iOS 为圆角分组 + 小号灰色组标题与脚注；
 * Android 组标题用主色。`fields` 分组在 Android 上不套卡片，输入框按 Material 3 描边样式单独排列。
 */
export function FormSection(props: {
  title?: string; footer?: string; action?: JSX.Element; fields?: boolean; children?: JSX.Element;
}) {
  const card = () => ios || !props.fields;
  return <View class="shrink-0 gap-2" role="group" accessibilityLabel={props.title}>
    <If when={props.title || props.action}>
      <FormHeader title={props.title ?? ""} action={props.action} />
    </If>
    <View class={card() ? groupClass : "gap-4"} style={card() ? continuousCornerStyle : undefined}>
      {props.children}
    </View>
    <If when={props.footer}>{footer =>
      <Text class={`px-4 ${footnoteText} leading-5 text-muted-foreground`}>{footer()}</Text>}
    </If>
  </View>;
}

/** 分组里的文本输入：iOS 为“标签 + 输入”的单行（17pt / 44pt）；Android 为标签在上的 Material 3 描边输入框（56dp）。 */
export function FormInput(props: {
  label: string; value: string; onChange: (value: string) => void; separated?: boolean;
  placeholder?: string; masked?: boolean; numeric?: boolean; maxLength?: number; disabled?: boolean; autoFocus?: boolean;
  error?: boolean;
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
      <Text class={`w-24 shrink-0 ${primaryText} ${props.error ? "font-medium text-destructive" : "text-foreground"}`}>{props.label}</Text>
      {input(`h-11 min-w-0 flex-1 bg-transparent ${primaryText} text-foreground disabled:opacity-45`)}
    </View>;
  }
  return <View class="min-w-0 gap-1.5">
    <Text class={`${footnoteText} font-medium ${props.error ? "text-destructive" : "text-muted-foreground"}`}>{props.label}</Text>
    {input(`h-14 w-full rounded-(--radius-field) border ${props.error ? "border-destructive focus:border-2 focus:border-destructive" : "border-input focus:border-2 focus:border-primary"} bg-card px-3.5 ${primaryText} text-foreground disabled:opacity-45 ${transitionColorsFast}`)}
  </View>;
}

/** 分组里“标签 + 尾部控件”的一行（选择菜单、按钮）：iOS 44pt / 17pt，Android 56dp / 16sp；可选说明。 */
export function FormRow(props: { label: string; hint?: string; error?: string; separated?: boolean; children?: JSX.Element }) {
  return <View class={`flex-row items-center justify-between gap-4 px-4 ${ios ? "min-h-11 py-2" : "min-h-14 py-2.5"}`}>
    <If when={props.separated}><Separator inset={16} /></If>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class={`${primaryText} text-foreground`}>{props.label}</Text>
      <If when={props.hint}>{hint =>
        <Text class={`${footnoteText} leading-5 text-muted-foreground`}>{hint()}</Text>
      }</If>
      <If when={props.error}>{error =>
        <Text class={`${footnoteText} leading-5 text-destructive`} role="alert">{error()}</Text>
      }</If>
    </View>
    {props.children}
  </View>;
}

/** 分组里的开关行，使用系统开关；可选副标题说明。 */
export function FormSwitch(props: {
  label: string;
  accessibilityLabel?: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  separated?: boolean;
  onChange: (value: boolean) => void;
}) {
  return <View class={`flex-row items-center justify-between gap-4 px-4 ${ios ? "min-h-11 py-2" : "min-h-14 py-2.5"}`}>
    <If when={props.separated}><Separator inset={16} /></If>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class={`${primaryText} text-foreground`}>{props.label}</Text>
      <If when={props.hint}>{hint =>
        <Text class={`${footnoteText} leading-5 text-muted-foreground`}>{hint()}</Text>
      }</If>
    </View>
    <Switch class={touchTargetHeight} accessibilityLabel={props.accessibilityLabel ?? props.label} checked={props.checked} disabled={props.disabled}
      onChange={({ checked }) => props.onChange(checked)} />
  </View>;
}

/** 分组里的原生操作行（如更换密码 / 忘记已保存密码）：iOS 为内嵌行按钮（17pt / 44pt），Android 为 M3 48dp 涟漪行操作。 */
export function FormActionRow(props: {
  label: string;
  tone?: "primary" | "destructive" | "muted";
  separated?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const toneClass = () => props.tone === "destructive"
    ? "text-destructive"
    : props.tone === "muted"
      ? "text-muted-foreground"
      : "text-primary";
  return <View>
    <If when={props.separated}><Separator inset={16} /></If>
    {isAndroid ? (
      <View class={`min-h-12 flex-row items-center justify-between gap-3 px-4 py-2 ${props.disabled ? "opacity-45" : ""}`}
        role="button" accessible focusable={!props.disabled}
        accessibilityState={{ disabled: props.disabled }}
        accessibilityLabel={props.label}
        android={props.disabled ? undefined : androidRipple}
        onPress={props.disabled ? undefined : props.onPress}>
        <Text class={`${primaryText} font-medium ${toneClass()}`}>{props.label}</Text>
      </View>
    ) : (
      <Button class={`min-h-11 flex-row items-center justify-between gap-3 border border-transparent px-4 py-2 ${rowPress}`}
        accessibilityLabel={props.label} disabled={props.disabled} onPress={props.onPress}>
        <Text class={`${primaryText} font-medium ${toneClass()}`}>{props.label}</Text>
      </Button>
    )}
  </View>;
}

/** 可点击的列表行：图标、标题与副标题，尾部附件；iOS 进入下一层时带箭头，Android 带 Material 涟漪且不画右箭头。 */
export function ListRow(props: {
  icon: AppIconName; title: string; detail?: string; accessibilityLabel: string; separated?: boolean; disabled?: boolean;
  accessory?: JSX.Element; trailing?: JSX.Element; onPress: () => void;
}) {
  const content = (
    <>
      <View class="size-10 shrink-0 items-center justify-center rounded-(--radius) bg-primary/10" style={continuousCornerStyle}>
        <AppIcon name={props.icon} tone="primary" />
      </View>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class={`${primaryText} text-foreground`} style={{ numberOfLines: 1 }}>{props.title}</Text>
        <If when={props.detail}>{detail =>
          <Text class={`${footnoteText} text-muted-foreground`} style={{ numberOfLines: 1 }}>{detail()}</Text>}
        </If>
      </View>
      {props.accessory}
      <If when={ios && !props.trailing}>
        <View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </If>
    </>
  );
  return <View class="flex-row items-center">
    <If when={props.separated}><Separator inset={68} /></If>
    {isAndroid ? (
      <View class={`min-h-16 min-w-0 flex-1 flex-row items-center gap-3 py-2 pl-4 ${props.trailing ? "pr-1" : "pr-4"} ${props.disabled ? "opacity-45" : ""}`}
        role="button" accessible focusable={!props.disabled}
        accessibilityState={{ disabled: props.disabled }}
        accessibilityLabel={props.accessibilityLabel}
        android={props.disabled ? undefined : androidRipple}
        onPress={props.disabled ? undefined : props.onPress}>
        {content}
      </View>
    ) : (
      <Button class={`min-h-16 min-w-0 flex-1 flex-row items-center gap-3 border border-transparent py-2 pl-4 ${props.trailing ? "pr-1" : "pr-4"} ${rowPress}`}
        accessibilityLabel={props.accessibilityLabel} disabled={props.disabled} onPress={props.onPress}>
        {content}
      </Button>
    )}
    <If when={props.trailing}>{trailing => <View class="shrink-0 pr-2">{trailing()}</View>}</If>
  </View>;
}

/** 单选行：iOS 为选中项尾部打勾（17pt / 44pt），Android 为前置单选圆点 + Material 涟漪（56dp）；读屏准确播报 checked。 */
export function ChoiceRow(props: {
  title: string; detail?: string; selected: boolean; disabled?: boolean; separated?: boolean; warning?: boolean; onPress: () => void;
}) {
  return <View>
    <If when={props.separated}><Separator inset={ios ? 16 : 0} /></If>
    <View class={`${ios ? "min-h-11" : "min-h-14"} flex-row items-center gap-4 px-4 py-2.5 ${ios ? rowPress : ""} ${props.disabled ? "opacity-45" : ""}`}
      role="radio" accessible focusable={!props.disabled}
      accessibilityState={{ checked: props.selected, disabled: props.disabled }}
      accessibilityLabel={props.detail ? `${props.title} · ${props.detail}` : props.title}
      android={props.disabled ? undefined : androidRipple}
      onPress={props.disabled ? undefined : props.onPress}>
      <If when={!ios}>
        <View class={`size-5 shrink-0 items-center justify-center rounded-full border-2 ${props.selected ? "border-primary" : "border-muted-foreground"} ${transitionColorsFast}`}
          accessible={false}>
          <If when={props.selected}><View class="size-2.5 rounded-full bg-primary" /></If>
        </View>
      </If>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class={`${primaryText} text-foreground`}>{props.title}</Text>
        <If when={props.detail}>{detail =>
          <Text class={`${footnoteText} ${props.warning ? "text-warning" : "text-muted-foreground"}`}>{detail()}</Text>}
        </If>
      </View>
      <If when={ios && props.selected}><AppIcon name="check" size={18} tone="primary" /></If>
    </View>
  </View>;
}

/** 只读的“名称 — 值”行（iOS 的 value1 样式 17pt；Android 为两行文字 16sp）；可选图标与状态色。 */
export function ValueRow(props: { label: string; value: string; icon?: AppIconName; tone?: Tone; separated?: boolean }) {
  const valueTone = () => props.tone === "success"
    ? "text-success"
    : props.tone === "warning"
      ? "text-warning"
      : props.tone === "destructive"
        ? "text-destructive"
        : props.tone === "primary"
          ? "text-primary"
          : "text-muted-foreground";
  return <View class={`px-4 ${ios ? "min-h-11 flex-row items-center justify-between gap-3 py-2.5" : "min-h-14 flex-row items-center gap-3 py-2"}`}
    accessible accessibilityLabel={`${props.label} · ${props.value}`}>
    <If when={props.separated}><Separator inset={props.icon ? 48 : 16} /></If>
    <If when={props.icon}>{icon =>
      <View class="shrink-0"><AppIcon name={icon()} size={18} tone={props.tone ?? "muted"} /></View>
    }</If>
    <If when={ios} else={
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class={`${primaryText} text-foreground`}>{props.label}</Text>
        <Text class={`${footnoteText} ${valueTone()}`} style={{ numberOfLines: 2 }}>{props.value}</Text>
      </View>
    }>
      <Text class={`shrink-0 ${primaryText} text-foreground`}>{props.label}</Text>
      <Text class={`min-w-0 shrink text-right text-(length:--text-control) ${valueTone()}`} style={{ numberOfLines: 2 }}>{props.value}</Text>
    </If>
  </View>;
}
