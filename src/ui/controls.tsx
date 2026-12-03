import { Scroll, Text, View, computed, effect, platform, reduceMotion, safeArea, signal, token, type JSX, type StyleProp, type ViewStyle } from "nsh";
import {
  Button,
  Checkbox,
  Collapsible,
  DatePicker,
  Dialog,
  Input,
  MenuButton,
  MenuItem,
  Popover,
  Progress,
  Radio,
  RadioGroup,
  Select,
  Sheet,
  Switch,
  Tab,
  Tabs,
  Tooltip,
  type SelectEntry,
  type SelectItem,
} from "nsh/base";
import { DateTimePicker, SegmentedControl } from "nsh-system-controls";
import { NativeSpinner } from "tsyd-smartlink/native";
import { AppIcon, type AppIconName, type Tone } from "./AppIcon";
import {
  transitionAllFast,
  transitionColorsBase,
  transitionColorsFast,
  transitionOpacityBase,
  transitionTransformBase,
} from "./motion";
import type { SignalLevel } from "../lib/signal";
import {
  androidRipple,
  appleLiquidGlass,
  compactDialogBackdropClass,
  compactDialogSurfaceClass,
  compactDialogTextClass,
  continuousCornerStyle,
  floatingSurfaceBorderClass,
  floatingSurfaceClass,
  floatingSurfaceStyle,
  isAndroid,
  isIos,
  isLinux,
  isMacos,
  isWindows,
  macosPopoverBackdrop,
  windowsBlurBackdrop,
} from "./appearance";

/** 手机端按 iOS 44pt / Android 48dp 的触控尺寸放大控件，桌面端通过主题令牌统一尺寸与字号。 */
export const mobile = !platform.desktop;
export const touchTargetHeight = "min-h-(--control-h)";
const controlFocus = "focus-visible:border-ring disabled:opacity-45";
const pressButton = `${controlFocus} ${transitionAllFast} active:scale-(--press-scale) motion-reduce:active:scale-100`;
const pressIconButton = `${controlFocus} ${transitionAllFast} active:scale-(--icon-press-scale) motion-reduce:active:scale-100`;
const pressSurface = `${controlFocus} ${transitionColorsFast}`;
const controlHeight = "h-(--control-h)";
const controlHeightSm = "h-(--control-h-sm)";
const iconControlSize = "h-(--control-h) w-(--control-h)";
const iconControlSizeSm = "h-(--control-h-sm) w-(--control-h-sm)";
const buttonBase = `flex-row shrink-0 items-center justify-center gap-2 rounded-(--radius-button) border border-transparent`;
const controlText = "text-(length:--text-control)";
const choicePopupFrame = appleLiquidGlass
  ? "rounded-(--radius-dialog) shadow-lg"
  : `rounded-(--radius-card) ${floatingSurfaceBorderClass} ${isWindows ? "shadow-lg" : "shadow-md"}`;
const choiceItemHeight = isMacos ? "min-h-8 py-1" : controlHeight;
const choiceSelection = isMacos
  ? "group selected:font-semibold"
  : isWindows
    ? "group selected:font-semibold selected:bg-muted/70"
    : "selected:text-primary";
const choiceTrigger = `w-full flex-row ${controlHeight} items-center justify-between gap-2 rounded-(--radius-field) border border-input bg-action-surface px-2.5 hover:bg-action-surface-hover active:bg-action-surface-pressed ${pressSurface}`;
const variants = {
  primary: { surface: "bg-primary hover:bg-primary-hover active:bg-primary-pressed", text: "text-primary-foreground", icon: "primary-foreground" },
  quiet: { surface: "bg-transparent hover:bg-foreground/7 active:bg-foreground/12 selected:bg-foreground/9", text: "text-foreground", icon: "foreground" },
  // 手机端的次要按钮与 iOS / Android 的灰底按钮一致，不画描边。
  outline: {
    surface: mobile
      ? "bg-action-surface active:bg-action-surface-pressed"
      : "border-border bg-action-surface hover:bg-action-surface-hover active:bg-action-surface-pressed",
    text: "text-foreground",
    icon: "foreground",
  },
  danger: { surface: "bg-destructive hover:bg-destructive-hover active:bg-destructive-pressed", text: "text-destructive-foreground", icon: "destructive-foreground" },
  "danger-outline": {
    surface: mobile
      ? "bg-action-surface active:bg-action-surface-pressed"
      : "border-border bg-action-surface hover:bg-action-surface-hover active:bg-action-surface-pressed",
    text: "text-destructive",
    icon: "destructive",
  },
} as const;
const tones: Record<Tone, string> = {
  muted: "text-muted-foreground", primary: "text-primary", success: "text-success",
  warning: "text-warning", destructive: "text-destructive", info: "text-info",
};
const tintedBadgeSurfaces: Record<Tone, string> = {
  muted: "border-border/60 bg-muted",
  primary: "border-primary/20 bg-primary/12",
  success: "border-success/20 bg-success/12",
  warning: "border-warning/20 bg-warning-surface",
  destructive: "border-destructive/20 bg-error-surface",
  info: "border-info/20 bg-info/12",
};
const solidBadgeStyles: Record<Tone, { surface: string; text: string }> = {
  muted: { surface: "border-border bg-muted", text: "text-foreground" },
  primary: { surface: "border-primary bg-primary", text: "text-primary-foreground" },
  success: { surface: "border-success bg-success", text: "text-primary-foreground" },
  warning: { surface: "border-warning bg-warning", text: "text-warning-foreground" },
  destructive: { surface: "border-destructive bg-destructive", text: "text-destructive-foreground" },
  info: { surface: "border-info bg-info", text: "text-primary-foreground" },
};

const spinnerTrackOpacity = {
  foreground: 0.25,
  "primary-foreground": 0.35,
  "destructive-foreground": 0.35,
  destructive: 0.25,
  muted: 0.25,
} as const;

/** 不确定时长的进行中指示。旁边的文字负责说明，指示本身不进入读屏。 */
export function Spinner(props: { size?: "sm" | "md" | "lg"; tone?: keyof typeof spinnerTrackOpacity }) {
  const diameter = () => props.size === "lg" ? 24 : props.size === "sm" ? 12 : 16;
  const tone = () => props.tone ?? "foreground";
  const tint = () => {
    const name = tone();
    return token(name === "muted" ? "muted-foreground" : name);
  };
  return <NativeSpinner diameter={diameter()} tint={tint()} trackOpacity={spinnerTrackOpacity[tone()]} />;
}

export function Action(props: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: keyof typeof variants;
  size?: "sm" | "md";
  icon?: AppIconName;
  iconOnly?: boolean;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  class?: string;
}) {
  const iconDanger = () => props.variant === "danger" && props.iconOnly;
  const appearance = () => variants[props.variant ?? "outline"];
  const iconTone = () => iconDanger() ? "destructive" : appearance().icon;
  const surface = () => isAndroid && props.variant === "quiet" && props.selected
    ? "bg-muted" : appearance().surface;
  const sizeClass = () => {
    const compact = props.size === "sm";
    if (props.iconOnly) return compact ? `${iconControlSizeSm} px-0` : `${iconControlSize} px-0`;
    if (compact) return `${controlHeightSm} px-2.5`;
    return `${controlHeight} ${mobile ? "px-4" : isLinux ? "px-3.5" : "px-3"}`;
  };
  const classes = () => `${buttonBase} ${sizeClass()} ${iconDanger() ? "bg-transparent hover:bg-destructive/10 active:bg-destructive/16" : surface()} ${props.class ?? ""}`;
  const content = () => <>
    <If when={props.busy}><Spinner tone={iconTone()} /></If>
    <If when={props.busy ? undefined : props.icon}>{name => <AppIcon name={name()} size={16} tone={iconTone()} />}</If>
    <If when={!props.iconOnly}>
      <Text class={`${controlText} font-semibold ${appearance().text}`}>{props.label}</Text>
    </If>
  </>;
  if (isAndroid) {
    return <Tap class={`overflow-hidden ${classes()}`} style={continuousCornerStyle}
      accessibilityLabel={props.accessibilityLabel ?? props.label} disabled={props.disabled || props.busy}
      selected={props.selected} onPress={props.onPress}>{content()}</Tap>;
  }
  return (
    <Button class={`${classes()} ${props.iconOnly ? pressIconButton : pressButton}`}
      style={continuousCornerStyle}
      accessibilityLabel={props.accessibilityLabel ?? props.label} disabled={props.disabled || props.busy}
      selected={props.selected} onPress={props.onPress}
      tooltip={props.iconOnly ? <TooltipLabel label={props.label} /> : undefined}>{content()}</Button>
  );
}

export function TooltipLabel(props: { label: string }) {
  return <Tooltip class={`rounded-(--radius) ${floatingSurfaceBorderClass} ${floatingSurfaceClass} px-2 py-1 shadow-sm`} style={floatingSurfaceStyle}>
    <Text class="text-xs text-popover-foreground">{props.label}</Text>
  </Tooltip>;
}

/**
 * 页面里整块可按的区域（卡片、列表行、工具条入口）：统一按下、禁用、焦点与过渡反馈，页面不再直接拼 `Button`。
 * Android 为 Material 原生涟漪（`Button` 不接受 `android={{ ripple }}`，这里用带按钮角色的视图）；
 * `expanded` 用于展开/收起类入口，读屏播报展开状态而不是“已选中”。
 */
export function Tap(props: {
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  expanded?: boolean;
  /** `surface`：按下加深底色（默认）；`wash`：按下铺底色，用于列表行与卡片（不缩放）。 */
  feedback?: "opacity" | "wash" | "surface";
  class?: string;
  style?: StyleProp<ViewStyle>;
  children?: JSX.Element;
}) {
  const base = `border border-transparent focus-visible:border-ring ${transitionColorsFast}`;
  const feedback = () => props.feedback === "wash" ? "active:bg-muted" : "active:bg-foreground/10";
  if (isAndroid || props.expanded !== undefined) {
    return <View class={`${base} ${isAndroid ? "" : feedback()} ${props.disabled ? "opacity-45" : ""} ${props.class ?? ""}`}
      style={props.style} role="button" accessible focusable={!props.disabled}
      accessibilityState={{ disabled: !!props.disabled, selected: props.selected, expanded: props.expanded }}
      accessibilityLabel={props.accessibilityLabel} android={props.disabled ? undefined : androidRipple}
      onPress={props.disabled ? undefined : props.onPress}>{props.children}</View>;
  }
  return <Button class={`${base} ${feedback()} disabled:opacity-45 ${props.class ?? ""}`} style={props.style}
    accessibilityLabel={props.accessibilityLabel} disabled={props.disabled} selected={props.selected}
    onPress={props.onPress}>{props.children}</Button>;
}

/** 折叠分区封装：统一供设置等页面使用，不暴露底层 nsh/base 细节。 */
export function CollapsibleSection(props: { open: boolean; content: JSX.Element; children: JSX.Element }) {
  return <Collapsible open={props.open} content={props.content}>{props.children}</Collapsible>;
}

/** 页面内的分区。plain 用于已经处在面板或对话框里的分区，避免卡片套卡片。 */
export function Section(props: { title?: string; actions?: JSX.Element; children?: JSX.Element; class?: string; plain?: boolean }) {
  const surface = isIos ? "rounded-(--radius-card) bg-card p-4" : "rounded-(--radius-card) border border-border bg-card p-4";
  return <View class={`shrink-0 gap-3 ${props.plain ? "" : surface} ${props.class ?? ""}`} style={props.plain ? undefined : continuousCornerStyle}>
    <If when={props.title}>{title => <View class="flex-row items-center justify-between gap-2">
      <Text class="text-base font-semibold text-foreground" role="header">{title()}</Text>
      {props.actions}
    </View>}</If>
    {props.children}
  </View>;
}

export function Heading(props: { title: string; children?: JSX.Element }) {
  return <View class="flex-row min-h-10 shrink-0 items-center justify-between gap-3">
    <Text class="text-2xl font-semibold text-foreground" role="header">{props.title}</Text>
    {props.children}
  </View>;
}

export function Copy(props: { text: string; tone?: Tone; small?: boolean }) {
  return <Text class={`${props.small ? "text-xs" : "text-sm"} ${tones[props.tone ?? "muted"]}`}>{props.text}</Text>;
}

export function Badge(props: {
  label: string;
  tone?: Tone;
  variant?: "neutral" | "tinted" | "solid";
  size?: "sm" | "md";
}) {
  const tone = () => props.tone ?? "muted";
  const variant = () => props.variant ?? "tinted";
  const frameClass = () => {
    const pad = props.size === "md" ? "min-h-6 px-2.5 py-0.5" : "min-h-5 px-2 py-0.5";
    const style = variant() === "solid"
      ? solidBadgeStyles[tone()].surface
      : variant() === "neutral"
        ? "border-border bg-card"
        : tintedBadgeSurfaces[tone()];
    return `shrink-0 self-start items-center justify-center rounded-full border ${pad} ${style}`;
  };
  const textClass = () => variant() === "solid" ? solidBadgeStyles[tone()].text : tones[tone()];
  return <View class={frameClass()}>
    <Text class={`text-xs font-semibold ${textClass()}`}>{props.label}</Text>
  </View>;
}

const signalBarCount: Record<SignalLevel, number> = { weak: 1, medium: 2, strong: 3, unknown: 0 };

/** 蓝牙信号格：常态单色前景，仅弱信号标 warning，避免把主色当作状态色。 */
export function SignalBars(props: { level: SignalLevel; label?: string; decorative?: boolean; tooltip?: JSX.Element }) {
  const strength = () => signalBarCount[props.level];
  const color = () => props.level === "weak" ? "bg-warning" : props.level === "unknown" ? "bg-muted-foreground" : "bg-foreground/85";
  return <View class="shrink-0 flex-row items-end gap-0.5"
    accessible={props.decorative ? false : true}
    accessibilityLabel={props.decorative ? undefined : props.label}
    tooltip={props.tooltip}>
    <Each of={[5, 8.5, 12]}>{(height, index) => <View
      class={`w-0.5 rounded-full ${color()} ${index() < strength() ? "" : "opacity-20"}`}
      style={{ height: height() }} />}</Each>
  </View>;
}

export function Notice(props: { message: string; tone?: Tone }) {
  return <If when={props.message}>{message => (
    <View class={`shrink-0 rounded-(--radius) border px-3 py-2.5 ${props.tone === "destructive"
      ? "bg-error-surface border-error-border" : props.tone === "warning"
        ? "bg-warning-surface border-warning-border" : "bg-card border-border"}`}
      style={continuousCornerStyle} role="alert">
      <Text class={`text-sm leading-5 ${props.tone === "destructive" || props.tone === "warning" ? "text-foreground" : tones[props.tone ?? "info"]}`}>{message()}</Text>
    </View>
  )}</If>;
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder?: string;
  masked?: boolean;
  numeric?: boolean;
  maxLength?: number;
  disabled?: boolean;
  autoFocus?: boolean;
  error?: boolean;
  autoComplete?: "off" | "one-time-code";
}) {
  const heightAndPad = isAndroid
    ? "h-14 px-3.5 text-(length:--text-body)"
    : isIos
      ? "h-(--control-h) px-3 text-(length:--text-body)"
      : isLinux
        ? "h-(--control-h) px-3 text-(length:--text-control)"
        : "h-(--control-h) px-2.5 text-(length:--text-control)";
  const borderClass = () => props.error
    ? "border border-destructive focus:border-destructive"
    : isWindows
      ? "border border-input border-b-muted-foreground/50 focus:border-input focus:border-b-2 focus:border-b-primary"
      : isAndroid
        ? "border border-input focus:border-2 focus:border-primary"
        : "border border-input focus:border-ring";
  return <View class="min-w-0 gap-1">
    <Text class={`text-xs font-medium ${props.error ? "text-destructive" : "text-muted-foreground"}`}>{props.label}</Text>
    <Input class={`${heightAndPad} w-full rounded-(--radius-field) ${borderClass()} bg-surface text-foreground disabled:opacity-45 ${transitionColorsFast}`}
      accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder} disabled={props.disabled} readonly={props.disabled}
      masked={props.masked} keyboardType={props.numeric ? "number-pad" : "default"} autoComplete={props.autoComplete ?? "off"}
      autoCapitalize="none" autoCorrect={false} maxLength={props.maxLength} autoFocus={props.autoFocus}
      onChange={({ value }) => props.onChange(value)} onSubmit={() => props.onSubmit?.()} />
  </View>;
}

function renderMacChoice(item: SelectEntry) {
  return <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
    <View class="w-4 shrink-0 items-center justify-center opacity-0 group-selected:opacity-100" accessible={false}>
      <AppIcon name="check" size={14} tone="foreground" />
    </View>
    <Text class="min-w-0 flex-1">{item.title}</Text>
  </View>;
}

function renderWindowsChoice(item: SelectEntry) {
  return <View class="min-w-0 flex-1 flex-row items-center gap-2">
    <View class="h-4 w-[3px] shrink-0 rounded-full bg-primary opacity-0 group-selected:opacity-100" accessible={false} />
    <Text class="min-w-0 flex-1">{item.title}</Text>
  </View>;
}

type ChoiceProps = {
  label: string;
  value: string | null;
  items: SelectItem[];
  onChange: (value: string) => void;
  disabled?: boolean;
  onOpen?: () => void;
  hideLabel?: boolean;
  placeholder?: string;
  /** 选项少且固定的选择器可在手机端用贴近字段的菜单。 */
  compact?: boolean;
};

export function Choice(props: ChoiceProps) {
  const selected = () => props.items.find(item => "value" in item && item.value === props.value)?.title;
  const title = () => selected() ?? props.placeholder ?? props.label;
  const triggerContent = () => <>
    <Text class={`min-w-0 shrink ${controlText} ${selected() === undefined && props.placeholder ? "text-muted-foreground" : "text-foreground"}`} style={{ numberOfLines: 1 }}>{title()}</Text>
    <View class="shrink-0 -rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
  </>;
  const flatItems = () => !props.onOpen && props.items.length > 0 && props.items.every(item => !item.group);
  // macOS (NSMenu)、Linux (GTK 菜单) 短固定列表与 iOS compact 模式均使用系统原生 MenuButton。
  const useNativeMenu = () => flatItems() && (
    ((isMacos || isLinux) && props.items.length <= 12)
    || (isIos && !!props.compact)
  );
  const useAndroidMenu = () => isAndroid && !!props.compact && flatItems();
  // 只在呈现方式真的变化时才换控件：选项内容变化（切换语言、刷新串口）不应重建已打开的菜单或列表。
  const presentation = computed(() => useNativeMenu() ? "native" : useAndroidMenu() ? "android" : "select");
  const accessibilityLabel = () => title() === props.label ? props.label : `${props.label}, ${title()}`;
  function choose(value: string) {
    if (!props.disabled && value !== props.value && props.items.some(item => item.value === value && !item.disabled)) {
      props.onChange(value);
    }
  }

  return <View class="min-w-0 gap-1">
    <If when={!props.hideLabel}><Text class="text-xs font-medium text-muted-foreground">{props.label}</Text></If>
    {presentation() === "native" ? <MenuButton class={choiceTrigger}
      style={continuousCornerStyle}
      accessibilityLabel={accessibilityLabel()} disabled={props.disabled}
      items={props.items.map(item => ({ id: item.value, label: item.title, checked: item.value === props.value, disabled: item.disabled }))}
      onSelect={({ id }) => choose(id)}>{triggerContent()}</MenuButton>
    : presentation() === "android" ? <AndroidChoiceMenu items={props.items} value={props.value}
      disabled={props.disabled} accessibilityLabel={accessibilityLabel()} onSelect={choose}>{triggerContent()}</AndroidChoiceMenu>
    : <Select accessibilityLabel={props.label} value={props.value} items={props.items}
      class="w-full" disabled={props.disabled} onOpen={props.onOpen}
      popupClass={`${choicePopupFrame} ${floatingSurfaceClass} p-1`} popupStyle={floatingSurfaceStyle}
      backdropClass={mobile ? "bg-overlay" : undefined}
      itemClass={`${choiceItemHeight} rounded-(--radius) px-2 ${controlText} text-foreground focus:bg-muted ${choiceSelection} disabled:opacity-45 ${transitionColorsFast}`}
      renderItem={isMacos ? renderMacChoice : isWindows ? renderWindowsChoice : undefined}
      onChange={event => { if (event.value !== null) props.onChange(event.value); }}
      trigger={<View class={choiceTrigger} style={continuousCornerStyle}>{triggerContent()}</View>} />}
  </View>;
}

function AndroidChoiceMenu(props: Pick<ChoiceProps, "items" | "value" | "disabled"> & {
  accessibilityLabel: string;
  onSelect: (value: string) => void;
  children?: JSX.Element;
}) {
  const open = signal(false);
  effect(() => { if (props.disabled) open.set(false); });

  return <Popover open={open()} onOpenChange={event => open.set(event.open)} align="start" offset={4}
    popupClass={`min-w-48 max-w-72 rounded-(--radius-card) border border-border bg-popover p-1 shadow-md ${transitionOpacityBase}`}
    popupStartingClass="opacity-0" popupEndingClass="opacity-0"
    trigger={<Button class={choiceTrigger} disabled={props.disabled} accessibilityLabel={props.accessibilityLabel}>{props.children}</Button>}>
    <Scroll class="max-h-60 shrink" role="menu" accessibilityLabel={props.accessibilityLabel}>
      <Each of={props.items} key={item => item.value}>{item => <MenuItem role="menuitemradio"
        class={`group min-h-12 flex-row items-center gap-2 rounded-(--radius) border border-transparent px-2 checked:bg-muted active:bg-muted focus-visible:border-ring disabled:opacity-45 ${transitionColorsFast}`}
        checked={item().value === props.value} disabled={item().disabled} accessibilityLabel={item().title}
        indicator={<View class="w-4 items-center justify-center opacity-0 group-checked:opacity-100" accessible={false}>
          <AppIcon name="check" size={14} tone="primary" />
        </View>}
        onSelect={() => { open.set(false); props.onSelect(item().value); }}>
        <Text class={`min-w-0 flex-1 ${controlText} text-popover-foreground`}>{item().title}</Text>
      </MenuItem>}</Each>
    </Scroll>
  </Popover>;
}

export function RadioChoices(props: Pick<ChoiceProps, "label" | "items" | "value" | "onChange">) {
  return <RadioGroup class="flex-row flex-wrap gap-x-3" accessibilityLabel={props.label}>
    <Each of={props.items} key={item => item.value}>{item =>
      <Radio class={`group ${controlHeight} flex-row items-center gap-1.5 rounded-(--radius) border border-transparent px-1.5 hover:bg-muted/70 active:bg-muted ${pressSurface}`}
        accessibilityLabel={item().title} checked={item().value === props.value} disabled={item().disabled}
        onChange={() => props.onChange(item().value)}>
        <View class={`size-4 items-center justify-center rounded-full border border-muted-foreground group-checked:border-primary ${transitionColorsFast}`} accessible={false}>
          <View class={`size-2 rounded-full bg-primary opacity-0 group-checked:opacity-100 ${transitionOpacityBase}`} />
        </View>
        <Text class={`${controlText} text-foreground`}>{item().title}</Text>
      </Radio>
    }</Each>
  </RadioGroup>;
}

export function Toggle(props: { label: string; checked: boolean; disabled?: boolean; hideLabel?: boolean; onChange: (value: boolean) => void }) {
  // Windows Fluent 风格：空心圆角轨道 + 12px 滑块；macOS / Linux 使用系统强调色（primary）；移动端回退使用 switch-on。
  const trackClass = isWindows
    ? `h-5 w-10 justify-center rounded-full border border-input bg-transparent p-0.5 checked:bg-primary checked:border-primary disabled:opacity-45 ${transitionColorsBase}`
    : mobile
      ? `h-6 w-11 justify-center rounded-full border border-switch-off-border bg-switch-off p-0.5 checked:bg-switch-on checked:border-switch-on disabled:opacity-45 ${transitionColorsBase}`
      : `h-6 w-11 justify-center rounded-full border border-switch-off-border bg-switch-off p-0.5 checked:bg-primary checked:border-primary disabled:opacity-45 ${transitionColorsBase}`;
  const thumbClass = isWindows
    ? `h-3 w-3 rounded-full bg-muted-foreground checked:bg-primary-foreground checked:translate-x-5 ${transitionTransformBase}`
    : `h-[18px] w-[18px] rounded-full bg-switch-thumb checked:translate-x-5 ${transitionTransformBase}`;
  return <Switch class="flex-row min-h-8 items-center gap-2 rounded-(--radius) border border-transparent focus-visible:border-ring"
    trackClass={trackClass} thumbClass={thumbClass}
    accessibilityLabel={props.label} checked={props.checked} disabled={props.disabled}
    onChange={({ checked }) => props.onChange(checked)}>
    <If when={!props.hideLabel}><Text class="text-sm text-foreground">{props.label}</Text></If>
  </Switch>;
}

export function CheckOption(props: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <Checkbox class={`flex-row items-start gap-3 rounded-(--radius-card) border border-transparent bg-muted px-3 py-3 hover:bg-action-surface-hover active:bg-action-surface-pressed ${pressSurface}`}
    style={continuousCornerStyle}
    accessibilityLabel={`${props.label} · ${props.hint}`} checked={props.checked} disabled={props.disabled}
    indicatorClass={`mt-0.5 size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-surface checked:border-primary checked:bg-primary ${transitionColorsFast}`}
    indicator={<If when={props.checked}><AppIcon name="check" size={12} tone="primary-foreground" /></If>}
    onChange={({ checked }) => props.onChange(checked)}>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-sm font-semibold text-foreground">{props.label}</Text>
      <Copy text={props.hint} small />
    </View>
  </Checkbox>;
}

export type Option<T> = { id: T; label: string; icon?: AppIconName; disabled?: boolean; hint?: string };

export function SidebarTabs<T extends string>(props: {
  label: string; items: readonly Option<T>[]; value: T; onChange: (value: T) => void;
}) {
  const rowHeight = isLinux ? "min-h-9.5" : isWindows ? "min-h-9" : "min-h-8";
  const textSize = isLinux ? "text-sm" : "text-(length:--text-footnote)";
  return <Tabs class="gap-0.5" accessibilityLabel={props.label}>
    <Each of={props.items} key={item => item.id}>{item => {
      const selected = () => item().id === props.value;
      return <Tab selected={selected()} onPress={() => props.onChange(item().id)}
        class={`${rowHeight} w-full flex-row items-center gap-2 rounded-(--radius) border border-transparent px-2.5 py-1.5 hover:bg-muted/70 active:bg-muted selected:bg-sidebar-accent focus-visible:border-ring ${transitionColorsFast}`}>
        <If when={isWindows}>
          <View class={`h-4 w-[3px] shrink-0 rounded-full bg-primary ${selected() ? "opacity-100" : "opacity-0"}`} accessible={false} />
        </If>
        <Text class={`min-w-0 flex-1 ${textSize} text-foreground ${selected() ? "font-semibold" : "font-normal"}`}>
          {item().label}
        </Text>
      </Tab>;
    }}</Each>
  </Tabs>;
}
/**
 * 选项切换：
 * - iOS 为原生分段控件；
 * - Android 为 Material 3 下划线页签；
 * - Windows 为 Fluent Design 下划线页签；
 * - macOS / Linux 为圆角分段轨道；
 * - `cards` 是配网方式这类带说明的选择卡，在各平台保持一致。
 */
export function Segments<T extends string>(props: {
  label: string;
  items: readonly Option<T>[];
  value: T;
  fill?: boolean;
  cards?: boolean;
  onChange: (value: T) => void;
}) {
  if (isIos && !props.cards) return <NativeSegments {...props} />;
  const underline = (isAndroid || isWindows) && !props.cards;
  const hasHints = () => props.items.some(item => item.hint);
  const container = () => props.cards
    ? "gap-2"
    : underline
      ? "gap-1 border-b border-border"
      : "gap-1 rounded-(--radius) border border-border bg-muted p-1";
  const indicator = () => props.cards
    ? undefined
    : underline
      ? "bottom-0 h-[3px] rounded-t-full bg-primary"
      : "inset-y-1 rounded-(--radius) bg-card shadow-xs";
  const tabHeight = () => underline
    ? (isAndroid ? "h-12" : hasHints() ? "min-h-11 py-1" : "h-9")
    : props.cards
      ? "min-h-12 border-border bg-card hover:bg-muted/50 selected:border-primary selected:bg-primary/5"
      : hasHints()
        ? "min-h-12 border-transparent"
        : mobile ? "h-10 border-transparent" : `${controlHeight} border-transparent`;
  return <View role="group" accessibilityLabel={props.label}>
    <Tabs class={`flex-row shrink-0 ${container()} ${props.fill ? "w-full" : ""}`}
      style={props.cards || underline ? undefined : continuousCornerStyle}
      indicatorClass={indicator()}>
      <Each of={props.items} key={item => item.id}>{item => (
        <Tab selected={props.value === item().id} disabled={item().disabled}
          accessibilityLabel={item().hint ? `${item().label} · ${item().hint}` : item().label}
          class={`items-center justify-center gap-0.5 ${underline ? "rounded-t-(--radius-field) border-transparent hover:bg-foreground/5 active:bg-foreground/10" : "rounded-(--radius) active:bg-foreground/8"} border px-3 ${pressSurface} ${tabHeight()} ${props.fill ? "min-w-0 flex-1" : ""}`}
          style={props.cards ? continuousCornerStyle : undefined}
          onPress={() => props.onChange(item().id)}>
          <View class="flex-row items-center justify-center gap-2">
            <If when={item().icon}>{icon => <AppIcon name={icon()} tone={props.value === item().id ? "primary" : "muted"} />}</If>
            <Text class={props.value === item().id
              ? (isWindows ? "text-sm font-semibold text-foreground" : "text-sm font-semibold text-primary")
              : "text-sm text-muted-foreground"}>{item().label}</Text>
          </View>
          <If when={item().hint}>{hint => <Text class="text-center text-xs font-medium text-warning">{hint()}</Text>}</If>
        </Tab>
      )}</Each>
    </Tabs>
  </View>;
}

function NativeSegments<T extends string>(props: { label: string; items: readonly Option<T>[]; value: T; fill?: boolean; onChange: (value: T) => void }) {
  const hinted = () => props.items.filter(item => item.hint);
  return <View class="shrink-0 gap-1.5" role="group" accessibilityLabel={props.label}>
    <SegmentedControl class={props.fill ? "w-full" : "self-start"}
      items={props.items.map(item => ({ title: item.label, disabled: item.disabled }))}
      selectedIndex={Math.max(0, props.items.findIndex(item => item.id === props.value))}
      onChange={({ index }) => { const item = props.items[index]; if (item) props.onChange(item.id); }} />
    <Each of={hinted()} key={item => item.id}>{item =>
      <Text class="text-(length:--text-footnote) text-warning">{`${item().label} · ${item().hint}`}</Text>}
    </Each>
  </View>;
}

export function Modal(props: {
  title: string;
  open: boolean;
  onClose: () => void;
  locked?: boolean;
  actions?: JSX.Element;
  children?: JSX.Element;
  wide?: boolean;
  width?: number;
}) {
  if (mobile) return <BottomSheet {...props} />;
  return <Dialog open={props.open} accessibilityLabel={props.title}
    class="m-auto max-h-[90%] max-w-[95%] shrink-1 gap-4 rounded-(--radius-dialog) border border-border bg-surface p-5 shadow-xl"
    style={{ width: props.width ?? (props.wide ? 760 : 480), ...continuousCornerStyle }}
    backdropClass="bg-overlay" animation={reduceMotion() ? "none" : "fade"}
    closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked}
    onOpenChange={({ open }) => { if (!open) props.onClose(); }}>
    <View class="flex-row min-h-8 items-center justify-between gap-3">
      <Text class="min-w-0 flex-1 text-base font-semibold text-popover-foreground" role="header">{props.title}</Text>
      {props.actions}
    </View>
    {props.children}
  </Dialog>;
}

/** 紧凑的桌面确认或格式选择弹窗；macOS/iOS 26+ 使用液态玻璃，macOS < 26 使用 AppKit 模糊材质，Windows 使用模糊材质。 */
export function CompactDialog(props: {
  title: string;
  description?: string;
  open: boolean;
  onClose: () => void;
  locked?: boolean;
  role?: "dialog" | "alertdialog";
  width?: number;
  children?: JSX.Element;
}) {
  return <Dialog open={props.open} role={props.role ?? "dialog"}
    accessibilityLabel={props.title} accessibilityDescription={props.description}
    class="m-auto max-w-[92%] overflow-hidden rounded-(--radius-dialog) bg-transparent shadow-lg"
    style={{ width: props.width ?? 360, ...continuousCornerStyle }}
    backdropClass={compactDialogBackdropClass} animation={reduceMotion() ? "none" : "fade"}
    closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked}
    onOpenChange={({ open }) => { if (!open) props.onClose(); }}>
    <View class={`gap-4 rounded-(--radius-dialog) ${floatingSurfaceBorderClass} ${compactDialogSurfaceClass} p-5`}
      macos={macosPopoverBackdrop} windows={windowsBlurBackdrop}
      style={floatingSurfaceStyle}>
      <View class="gap-1.5">
        <Text class="text-base font-semibold text-popover-foreground" role="header">{props.title}</Text>
        <If when={props.description}>{description =>
          <Text class={`text-sm leading-5 ${compactDialogTextClass}`}>{description()}</Text>
        }</If>
      </View>
      {props.children}
    </View>
  </Dialog>;
}

/**
 * 移动端原生底部面板：
 * - iOS 使用系统 `UISheetPresentationController` (`Dialog presentation="pageSheet"` + `detents` + 系统 `grabber`)；
 * - Android 使用 Material 底部面板 (`Sheet`)，支持下拉关闭与圆角顶栏。
 */
export function BottomSheet(props: {
  title: string;
  /** 标题下的一行说明（如设备数量）。 */
  subtitle?: string;
  open: boolean;
  onClose: () => void;
  locked?: boolean;
  detents?: ("medium" | "large")[];
  actions?: JSX.Element;
  /** 内容自带标题栏（如报警历史）时不再画面板标题，标题只作为读屏名称。 */
  headerHidden?: boolean;
  /** 内容是需要固定高度的列表（虚拟列表），Android 面板按固定高度展开；iOS 由系统分档决定高度。 */
  fill?: boolean;
  /** 内容自己处理左右留白（通栏列表）。 */
  flush?: boolean;
  children?: JSX.Element;
}) {
  const header = (titleClass: string) => <If when={!props.headerHidden}>
    <View class={`flex-row min-h-11 items-center justify-between gap-3 ${props.flush ? "px-5" : ""}`}>
      <View class="min-w-0 flex-1">
        <Text class={`${titleClass} font-semibold text-popover-foreground`} role="header">{props.title}</Text>
        <If when={props.subtitle}>{subtitle => <Text class="text-(length:--text-footnote) text-muted-foreground">{subtitle()}</Text>}</If>
      </View>
      {props.actions}
    </View>
  </If>;
  const padding = props.flush ? "" : "px-5";
  if (isIos) {
    return <Dialog open={props.open} presentation="pageSheet"
      detents={props.detents ?? ["medium", "large"]} grabber
      accessibilityLabel={props.title}
      closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked} closeOnSwipe={!props.locked}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
      class={`flex-1 gap-4 bg-surface pt-4 ${padding}`}
      style={{ paddingBottom: safeArea().bottom + (props.flush ? 0 : 16) }}>
      {header("text-(length:--text-body)")}
      {props.children}
    </Dialog>;
  }
  return <Sheet open={props.open} accessibilityLabel={props.title}
    closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked} closeOnSwipe={!props.locked}
    onOpenChange={({ open }) => { if (!open) props.onClose(); }}
    backdropClass="bg-overlay"
    popupClass={`${props.fill ? "h-[65%]" : "max-h-[92%]"} gap-4 rounded-t-(--radius-dialog) bg-surface pt-2.5 shadow-xl ${padding}`}
    popupStyle={{ paddingBottom: safeArea().bottom + (props.flush ? 0 : 16) }}>
    <View class="h-1 w-8 self-center rounded-full bg-muted-foreground/40" accessible={false} />
    {header("text-lg")}
    {props.children}
  </Sheet>;
}

/**
 * 进度条。进度未知时 NSH 把指示条的宽度与动效交给应用：这里铺满轨道并呼吸闪烁，
 * 不画一段固定宽度（否则会被读成“已完成 25% / 40%”）；减少动态效果时保持静止的半透明满条。
 */
export function ProgressBar(props: { label: string; secondaryLabel?: string; percent?: number | null; tone?: Tone; compact?: boolean }) {
  const color = () => props.tone === "warning" ? "bg-warning" : props.tone === "destructive" ? "bg-destructive" : "bg-primary";
  return <Progress accessibilityLabel={props.label} value={props.percent ?? undefined} indeterminate={props.percent == null}
    class="shrink-0 gap-1.5" trackClass={`${props.compact ? "h-1.5" : "h-2"} overflow-hidden rounded-full bg-border`}
    indicatorClass={`h-full rounded-full ${color()} ${props.percent == null ? "w-full opacity-60 animate-pulse motion-reduce:animate-none" : ""}`}>
    <View class="flex-row items-center justify-between gap-2">
      <Copy small text={props.label} />
      <If when={props.secondaryLabel}>{secondary =>
        <Text class="text-xs text-muted-foreground tabular-nums">{secondary()}</Text>
      }</If>
    </View>
  </Progress>;
}

/** 分组列表中打开下一层内容的一行：iOS 44pt / 17pt 带系统右箭头；Android M3 56dp / 16sp 无右箭头并带涟漪反馈。 */
export function NavigationRow(props: { label: string; hint?: string; onPress: () => void; separated?: boolean; disabled?: boolean }) {
  const rowText = "text-(length:--text-body)";
  const rowHeight = isAndroid ? "min-h-14" : "min-h-11";
  const content = (
    <>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class={`${rowText} text-foreground`}>{props.label}</Text>
        <If when={props.hint}>{hint => <Copy small text={hint()} />}</If>
      </View>
      <If when={!isAndroid}>
        <View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </If>
    </>
  );
  return <View>
    <If when={props.separated}>
      <View class="absolute right-0 top-0 h-px bg-border" style={{ left: isIos ? 16 : 0 }} accessible={false} />
    </If>
    {isAndroid ? (
      <Tap class={`${rowHeight} flex-row items-center justify-between gap-4 px-4 py-2`}
        accessibilityLabel={props.hint ? `${props.label} · ${props.hint}` : props.label} disabled={props.disabled} onPress={props.onPress}>
        {content}
      </Tap>
    ) : (
      <Button class={`${rowHeight} flex-row items-center justify-between gap-4 border border-transparent px-4 py-2 hover:bg-muted active:bg-action-surface-pressed ${pressSurface}`}
        accessibilityLabel={props.hint ? `${props.label} · ${props.hint}` : props.label} disabled={props.disabled} onPress={props.onPress}>
        {content}
      </Button>
    )}
  </View>;
}

/** 区域没有内容时的说明与下一步操作。 */
export function EmptyState(props: { icon: AppIconName; title: string; description?: string; busy?: boolean; action?: JSX.Element; class?: string }) {
  return <View class={`items-center justify-center gap-3 px-6 py-10 ${props.class ?? ""}`} role="group" accessibilityLabel={props.title}>
    <View class="size-12 items-center justify-center rounded-full bg-muted">
      <If when={props.busy} else={<AppIcon name={props.icon} size={24} tone="muted" />}><Spinner size="lg" tone="muted" /></If>
    </View>
    <View class="max-w-[360px] items-center gap-1">
      <Text class="text-center text-sm font-semibold text-foreground">{props.title}</Text>
      <If when={props.description}>{description => <Text class="text-center text-xs leading-5 text-muted-foreground">{description()}</Text>}</If>
    </View>
    <If when={props.action}>{action => <View class="mt-1">{action()}</View>}</If>
  </View>;
}

export function InfoLine(props: { label: string; value: string }) {
  return <View class="flex-row min-h-8 items-center justify-between gap-3 border-b border-border py-1">
    <Text class="shrink-0 text-sm text-muted-foreground">{props.label}</Text>
    <Text class="min-w-0 shrink text-right text-sm text-foreground">{props.value}</Text>
  </View>;
}

/** 日期选择器：iOS 与 Android 使用系统原生 DateTimePicker；桌面端使用弹层日历。 */
export function DateChoice(props: {
  label: string; ariaLabel: string; value: string; onChange: (date: string) => void; disabled?: boolean;
  before?: string; after?: string; previousMonthLabel: string; nextMonthLabel: string;
  emptyLabel: string; clearLabel: string; applyLabel: string; cancelLabel: string;
}) {
  if (isIos || isAndroid) {
    const draft = signal<string | null>(null);
    effect(() => { if (props.disabled || props.value) draft.set(null); });
    function startPicking() {
      const today = new Date();
      const pad = (value: number) => String(value).padStart(2, "0");
      let value = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
      if (props.after && value > props.after) value = props.after;
      if (props.before && value < props.before) value = props.before;
      draft.set(value);
    }
    function applyDate() {
      const value = draft();
      if (value === null || props.disabled) return;
      if ((props.before && value < props.before) || (props.after && value > props.after)) return;
      props.onChange(value);
      draft.set(null);
    }
    return <View class="min-w-0 flex-1 gap-1">
      <Text class="text-xs font-medium text-muted-foreground">{props.label}</Text>
      <If when={props.value} else={
        <Action label={props.emptyLabel} accessibilityLabel={`${props.ariaLabel}: ${props.emptyLabel}`}
          variant="outline" disabled={props.disabled} class="self-start" onPress={startPicking} />
      }>{value =>
        <View class="flex-row items-center gap-1">
          <DateTimePicker mode="date" value={value()} min={props.before} max={props.after}
            disabled={props.disabled} accessibilityLabel={`${props.ariaLabel}: ${value()}`}
            class={isAndroid ? "min-h-12 min-w-0 flex-1" : "min-h-11 min-w-0 shrink"}
            onChange={({ value: next }) => props.onChange(next)} />
          <Action label={props.clearLabel} icon="close" iconOnly variant="quiet" disabled={props.disabled} onPress={() => props.onChange("")} />
        </View>
      }</If>
      <BottomSheet open={draft() !== null} title={props.ariaLabel} onClose={() => draft.set(null)}
        actions={<Action label={props.cancelLabel} icon="close" iconOnly variant="quiet" onPress={() => draft.set(null)} />}>
        <DateTimePicker mode="date" value={draft()} min={props.before} max={props.after}
          accessibilityLabel={props.ariaLabel} onChange={({ value }) => draft.set(value)}
          class={isAndroid ? "min-h-12" : "min-h-11 self-start"} />
        <Action label={props.applyLabel} variant="primary" onPress={applyDate} />
      </BottomSheet>
    </View>;
  }

  const open = signal(false);
  // 日志页签隐藏后仍然挂载，禁用时也需要收掉原生日历浮层。
  effect(() => { if (props.disabled) open.set(false); });

  return <View class="min-w-0 flex-1 gap-1">
    <Text class="text-xs font-medium text-muted-foreground">{props.label}</Text>
    <DatePicker class="relative w-full disabled:opacity-45" value={props.value || null}
      open={open()} onOpenChange={({ open: next }) => open.set(next)}
      disabled={props.disabled} accessibilityLabel={`${props.ariaLabel}: ${props.value || "--"}`}
      dateFormat="%Y-%m-%d" align="start" offset={6}
      disabledMatcher={{ before: props.before, after: props.after }}
      previousAccessibilityLabel={props.previousMonthLabel} nextAccessibilityLabel={props.nextMonthLabel}
      popupClass={`${choicePopupFrame} ${floatingSurfaceClass} p-3`} popupStyle={floatingSurfaceStyle}
      headerClass="flex-row items-center gap-2 justify-between" rowClass="flex-row gap-1"
      monthClass="gap-1" itemClass={`h-8 min-w-8 rounded-(--radius) border border-transparent text-xs text-foreground tabular-nums hover:bg-muted selected:bg-primary selected:text-primary-foreground disabled:opacity-45 focus-visible:border-ring ${transitionColorsFast}`}
      trigger={<View class={`${controlHeight} w-full flex-row items-center justify-between gap-2 rounded-(--radius-field) border border-input bg-action-surface px-2.5 hover:bg-action-surface-hover active:bg-action-surface-pressed focus-visible:border-ring ${transitionColorsFast}`} style={continuousCornerStyle}>
        <Text class={`${controlText} tabular-nums text-foreground`}>{props.value || "--"}</Text>
        <View class="shrink-0 -rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </View>}
      onChange={({ value }) => { if (!Array.isArray(value)) props.onChange(value ?? ""); }} />
  </View>;
}
