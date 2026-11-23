import { Scroll, Text, View, effect, platform, reduceMotion, safeArea, signal, type JSX } from "nsh";
import { Button, Checkbox, DatePicker, Dialog, Input, MenuButton, MenuItem, Popover, Progress, Radio, RadioGroup, Select, Sheet, Switch, Tab, Tabs, Tooltip, type SelectEntry, type SelectItem } from "nsh/base";
import { SegmentedControl } from "nsh/mobile";
import { AppIcon, type AppIconName, type Tone } from "./AppIcon";
import { floatingSurfaceClass, floatingSurfaceStyle, macosLiquidGlass } from "./appearance";

/** 手机端按 iOS 44pt / Android 48dp 的触控尺寸放大控件，桌面端保持紧凑。 */
export const mobile = !platform.desktop;
export const touchTargetHeight = platform.os === "android" ? "min-h-12" : "min-h-11";
const press = "active:opacity-75 focus-visible:border-ring disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none";
const controlHeight = platform.os === "android" ? "h-12" : mobile ? "h-11" : "h-8";
const iconControlWidth = platform.os === "android" ? "w-12" : mobile ? "w-11" : "w-8";
const button = `flex-row shrink-0 items-center justify-center gap-2 rounded-(--radius) border border-transparent ${mobile ? `${touchTargetHeight} px-4` : "h-8 px-3"}`;
const controlText = mobile ? "text-[15px]" : "text-sm";
const macos = platform.os === "macos";
const popupBackground = floatingSurfaceClass ?? "bg-popover";
const choicePopupFrame = macosLiquidGlass ? "rounded-(--radius-dialog) shadow-md" : "rounded-(--radius) border border-border";
const choiceItemHeight = macos ? "min-h-8 py-1" : controlHeight;
const choiceSelection = macos ? "group selected:font-semibold"
  : platform.os === "windows" ? "selected:font-semibold" : "selected:text-primary";
const choiceTrigger = `w-full flex-row ${controlHeight} items-center justify-between gap-2 rounded-(--radius-field) border border-input bg-action-surface px-2 hover:bg-muted ${press}`;
const variants = {
  primary: { surface: "bg-primary hover:opacity-85", text: "text-primary-foreground", icon: "primary-foreground" },
  quiet: { surface: "bg-transparent hover:bg-muted selected:bg-muted", text: "text-foreground", icon: "foreground" },
  // 手机端的次要按钮与 iOS / Android 的灰底按钮一致，不画描边。
  outline: { surface: mobile ? "bg-action-surface" : "border-border bg-action-surface hover:bg-muted", text: "text-foreground", icon: "foreground" },
  danger: { surface: "bg-destructive hover:opacity-85", text: "text-destructive-foreground", icon: "destructive-foreground" },
  "danger-outline": { surface: mobile ? "bg-action-surface" : "border-border bg-action-surface hover:bg-muted", text: "text-destructive", icon: "destructive" },
} as const;
const tones: Record<Tone, string> = {
  muted: "text-muted-foreground", primary: "text-primary", success: "text-success",
  warning: "text-warning", destructive: "text-destructive", info: "text-info",
};

const spinnerTones = {
  foreground: "border-foreground/25 border-t-foreground",
  "primary-foreground": "border-primary-foreground/35 border-t-primary-foreground",
  "destructive-foreground": "border-destructive-foreground/35 border-t-destructive-foreground",
  destructive: "border-destructive/25 border-t-destructive",
  muted: "border-muted-foreground/25 border-t-muted-foreground",
} as const;

/** 不确定时长的进行中指示。旁边的文字负责说明，指示本身不进入读屏。 */
export function Spinner(props: { size?: "sm" | "md" | "lg"; tone?: keyof typeof spinnerTones }) {
  const size = () => props.size === "lg" ? "size-6" : props.size === "sm" ? "size-3" : "size-4";
  return <View class={`${size()} shrink-0 rounded-full border-2 ${spinnerTones[props.tone ?? "foreground"]} animate-spin motion-reduce:animate-none`}
    accessible={false} />;
}

export function Action(props: {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  variant?: keyof typeof variants;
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
  return (
    <Button class={`${button} ${press} ${iconDanger() ? "bg-transparent hover:bg-destructive/10" : appearance().surface} ${props.iconOnly ? `${iconControlWidth} px-0` : ""} ${props.class ?? ""}`}
      accessibilityLabel={props.accessibilityLabel ?? props.label} disabled={props.disabled || props.busy}
      selected={props.selected} onPress={props.onPress}
      tooltip={props.iconOnly ? <Tooltip class="rounded-(--radius) border border-border bg-popover px-2 py-1">
        <Text class="text-xs text-popover-foreground">{props.label}</Text>
      </Tooltip> : undefined}>
      <If when={props.busy}><Spinner tone={iconTone()} /></If>
      <If when={props.busy ? undefined : props.icon}>{name => <AppIcon name={name()} size={16} tone={iconTone()} />}</If>
      <If when={!props.iconOnly}>
        <Text class={`${controlText} font-semibold ${appearance().text}`}>{props.label}</Text>
      </If>
    </Button>
  );

}

/** 页面内的分区。plain 用于已经处在面板或对话框里的分区，避免卡片套卡片。 */
export function Section(props: { title?: string; actions?: JSX.Element; children?: JSX.Element; class?: string; plain?: boolean }) {
  return <View class={`shrink-0 gap-3 ${props.plain ? "" : "rounded-(--radius-card) border border-border bg-card p-4"} ${props.class ?? ""}`}>
    <If when={props.title}>{title => <View class="flex-row items-center justify-between gap-2">
      <Text class="text-base font-bold text-foreground" role="header">{title()}</Text>
      {props.actions}
    </View>}</If>
    {props.children}
  </View>;
}

export function Heading(props: { title: string; children?: JSX.Element }) {
  return <View class="flex-row min-h-10 shrink-0 items-center justify-between gap-3">
    <Text class="text-2xl font-bold text-foreground" role="header">{props.title}</Text>
    {props.children}
  </View>;
}

export function Copy(props: { text: string; tone?: Tone; small?: boolean }) {
  return <Text class={`${props.small ? "text-xs" : "text-sm"} ${tones[props.tone ?? "muted"]}`}>{props.text}</Text>;
}

export function Badge(props: { label: string; tone?: Tone }) {
  return <View class="shrink-0 self-start rounded-full border border-border bg-card px-2 py-1">
    <Text class={`text-xs font-semibold ${tones[props.tone ?? "muted"]}`}>{props.label}</Text>
  </View>;
}

export function Notice(props: { message: string; tone?: Tone }) {
  return <If when={props.message}>{message => (
    <View class={`shrink-0 rounded-(--radius) border px-3 py-2 ${props.tone === "destructive"
      ? "bg-error-surface border-error-border" : props.tone === "warning"
        ? "bg-warning-surface border-warning-border" : "bg-card border-border"}`} role="alert">
      <Text class={`text-sm ${props.tone === "destructive" || props.tone === "warning" ? "text-foreground" : tones[props.tone ?? "info"]}`}>{message()}</Text>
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
  autoComplete?: "off" | "one-time-code";
}) {
  return <View class="min-w-0 gap-1">
    <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
    <Input class={`${mobile ? "h-11 px-3 text-base" : "h-8 px-2 text-sm"} w-full rounded-(--radius-field) border border-input bg-surface text-foreground focus:border-ring disabled:opacity-45`}
      accessibilityLabel={props.label} value={props.value} placeholder={props.placeholder} disabled={props.disabled} readonly={props.disabled}
      masked={props.masked} keyboardType={props.numeric ? "number-pad" : "default"} autoComplete={props.autoComplete ?? "off"}
      autoCapitalize="none" autoCorrect={false} maxLength={props.maxLength} autoFocus={props.autoFocus}
      onChange={({ value }) => props.onChange(value)} onSubmit={() => props.onSubmit?.()} />
  </View>;
}

function renderMacChoice(item: SelectEntry) {
  return <View class="min-w-0 flex-1 flex-row items-center gap-1">
    <Text class="w-4 shrink-0 text-center font-semibold opacity-0 group-selected:opacity-100" accessible={false}>✓</Text>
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
  const anchored = () => mobile && props.compact && !props.onOpen && props.items.every(item => !item.group);
  const accessibilityLabel = () => title() === props.label ? props.label : `${props.label}, ${title()}`;
  function choose(value: string) {
    if (!props.disabled && value !== props.value && props.items.some(item => item.value === value && !item.disabled)) {
      props.onChange(value);
    }
  }

  return <View class="min-w-0 gap-1">
    <If when={!props.hideLabel}><Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text></If>
    {anchored() && platform.os === "ios" ? <MenuButton class={choiceTrigger}
      accessibilityLabel={accessibilityLabel()} disabled={props.disabled}
      items={props.items.map(item => ({ id: item.value, label: item.title, checked: item.value === props.value, disabled: item.disabled }))}
      onSelect={({ id }) => choose(id)}>{triggerContent()}</MenuButton>
    : anchored() && platform.os === "android" ? <AndroidChoiceMenu items={props.items} value={props.value}
      disabled={props.disabled} accessibilityLabel={accessibilityLabel()} onSelect={choose}>{triggerContent()}</AndroidChoiceMenu>
    : <Select accessibilityLabel={props.label} value={props.value} items={props.items}
      class="w-full" disabled={props.disabled} onOpen={props.onOpen}
      popupClass={`${choicePopupFrame} ${popupBackground} p-1`} popupStyle={floatingSurfaceStyle}
      backdropClass={mobile ? "bg-overlay" : undefined}
      itemClass={`${choiceItemHeight} rounded-(--radius) px-2 ${controlText} text-foreground focus:bg-muted ${choiceSelection} disabled:opacity-45`}
      renderItem={macos ? renderMacChoice : undefined}
      onChange={event => { if (event.value !== null) props.onChange(event.value); }}
      trigger={<View class={choiceTrigger}>{triggerContent()}</View>} />}
  </View>;
}

function AndroidChoiceMenu(props: Pick<ChoiceProps, "items" | "value" | "disabled"> & {
  accessibilityLabel: string;
  onSelect: (value: string) => void;
  children?: JSX.Element;
}) {
  const open = signal(false);
  effect(() => { if (props.disabled) open.set(false); });

  return <Popover open={open()} onOpenChange={event => open.set(event.open)} align="end" offset={4}
    popupClass="w-56 rounded-(--radius-card) bg-popover p-1 shadow-md transition-opacity duration-150 motion-reduce:transition-none"
    popupStartingClass="opacity-0" popupEndingClass="opacity-0"
    trigger={<Button class={choiceTrigger} disabled={props.disabled} accessibilityLabel={props.accessibilityLabel}>{props.children}</Button>}>
    <Scroll class="max-h-60 shrink" role="menu" accessibilityLabel={props.accessibilityLabel}>
      <Each of={props.items} key={item => item.value}>{item => <MenuItem role="menuitemradio"
        class="group min-h-12 flex-row items-center gap-2 rounded-(--radius) border border-transparent px-2 checked:bg-muted active:bg-muted focus-visible:border-ring disabled:opacity-45"
        checked={item().value === props.value} disabled={item().disabled} accessibilityLabel={item().title}
        indicator={<Text class="w-4 text-center text-primary opacity-0 group-checked:opacity-100" accessible={false}>✓</Text>}
        onSelect={() => { open.set(false); props.onSelect(item().value); }}>
        <Text class="min-w-0 flex-1 text-[15px] text-popover-foreground">{item().title}</Text>
      </MenuItem>}</Each>
    </Scroll>
  </Popover>;
}

export function RadioChoices(props: Pick<ChoiceProps, "label" | "items" | "value" | "onChange">) {
  return <RadioGroup class="flex-row flex-wrap gap-x-3" accessibilityLabel={props.label}>
    <Each of={props.items} key={item => item.value}>{item =>
      <Radio class={`group h-8 flex-row items-center gap-1.5 rounded-(--radius) border border-transparent px-1 ${press}`}
        accessibilityLabel={item().title} checked={item().value === props.value} disabled={item().disabled}
        onChange={() => props.onChange(item().value)}>
        <View class="size-4 items-center justify-center rounded-full border border-muted-foreground group-checked:border-primary" accessible={false}>
          <View class="size-2 rounded-full bg-primary opacity-0 group-checked:opacity-100" />
        </View>
        <Text class="text-sm text-foreground">{item().title}</Text>
      </Radio>
    }</Each>
  </RadioGroup>;
}

export function Toggle(props: { label: string; checked: boolean; disabled?: boolean; hideLabel?: boolean; onChange: (value: boolean) => void }) {
  return <Switch class="flex-row min-h-8 items-center gap-2 rounded-(--radius) border border-transparent focus-visible:border-ring"
    trackClass="h-6 w-11 justify-center rounded-full border border-switch-off-border bg-switch-off p-0.5 checked:bg-switch-on checked:border-switch-on disabled:opacity-45 transition-colors duration-150 motion-reduce:transition-none"
    thumbClass="h-[18px] w-[18px] rounded-full bg-switch-thumb checked:translate-x-5 transition-transform duration-150 motion-reduce:transition-none"
    accessibilityLabel={props.label} checked={props.checked} disabled={props.disabled}
    onChange={({ checked }) => props.onChange(checked)}>
    <If when={!props.hideLabel}><Text class="text-sm text-foreground">{props.label}</Text></If>
  </Switch>;
}

export function CheckOption(props: { label: string; hint: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <Checkbox class={`flex-row items-start gap-3 rounded-(--radius-card) border border-transparent bg-muted px-3 py-3 ${press}`}
    accessibilityLabel={`${props.label} · ${props.hint}`} checked={props.checked} disabled={props.disabled}
    indicatorClass="mt-0.5 size-4 shrink-0 items-center justify-center rounded-sm border border-input bg-surface checked:border-primary checked:bg-primary"
    indicator={<If when={props.checked}><Text class="text-xs font-bold text-primary-foreground">✓</Text></If>}
    onChange={({ checked }) => props.onChange(checked)}>
    <View class="min-w-0 flex-1 gap-0.5">
      <Text class="text-sm font-semibold text-foreground">{props.label}</Text>
      <Copy text={props.hint} small />
    </View>
  </Checkbox>;
}

export type Option<T> = { id: T; label: string; icon?: AppIconName; disabled?: boolean; hint?: string };
/**
 * 选项切换。手机上用系统样式：iOS 为原生分段控件，Android 为 Material 下划线页签；
 * `cards` 是配网方式这类带说明的选择卡，在各平台保持一致。
 */
export function Segments<T extends string>(props: {
  label: string;
  items: readonly Option<T>[];
  value: T;
  fill?: boolean;
  cards?: boolean;
  onChange: (value: T) => void;
}) {
  if (platform.os === "ios" && !props.cards) return <NativeSegments {...props} />;
  const underline = platform.os === "android" && !props.cards;
  const hasHints = () => props.items.some(item => item.hint);
  const container = () => props.cards ? "gap-2" : underline ? "border-b border-border"
    : "gap-1 rounded-(--radius) border border-border bg-muted p-1";
  const indicator = () => props.cards ? undefined : underline ? "bottom-0 h-[3px] rounded-t-full bg-primary"
    : "inset-y-1 rounded-(--radius) bg-card";
  return <View role="group" accessibilityLabel={props.label}>
    <Tabs class={`flex-row shrink-0 ${container()} ${props.fill ? "w-full" : ""}`} indicatorClass={indicator()}>
      <Each of={props.items} key={item => item.id}>{item => (
        <Tab selected={props.value === item().id} disabled={item().disabled}
          accessibilityLabel={item().hint ? `${item().label} · ${item().hint}` : item().label}
          class={`items-center justify-center gap-0.5 ${underline ? "h-12 border-transparent" : "rounded-(--radius)"} border px-3 ${press} ${underline ? "" : props.cards ? "min-h-12 border-border bg-card selected:border-primary selected:bg-primary/5" : hasHints() ? "min-h-12 border-transparent" : mobile ? "h-10 border-transparent" : "h-8 border-transparent"} ${props.fill ? "min-w-0 flex-1" : ""}`}
          onPress={() => props.onChange(item().id)}>
          <View class="flex-row items-center justify-center gap-2">
            <If when={item().icon}>{icon => <AppIcon name={icon()} />}</If>
            <Text class={props.value === item().id ? "text-sm font-semibold text-primary" : "text-sm text-foreground"}>{item().label}</Text>
          </View>
          <If when={item().hint}>{hint => <Text class="text-center text-xs font-semibold text-warning">{hint()}</Text>}</If>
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
      <Text class="text-[13px] text-warning">{`${item().label} · ${item().hint}`}</Text>}
    </Each>
  </View>;
}

export function Modal(props: {  title: string;
  open: boolean;
  onClose: () => void;
  locked?: boolean;
  actions?: JSX.Element;
  children?: JSX.Element;
  wide?: boolean;
  width?: number;
}) {
  if (mobile) return <MobileSheet {...props} />;
  return <Dialog open={props.open} accessibilityLabel={props.title}
    class="m-auto max-h-[90%] max-w-[95%] shrink-1 gap-4 rounded-(--radius-dialog) border border-border bg-surface p-5"
    style={{ width: props.width ?? (props.wide ? 760 : 480) }}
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

/** 手机端的对话框是底部面板：可下滑关闭，内容超出时在面板内滚动。 */
function MobileSheet(props: { title: string; open: boolean; onClose: () => void; locked?: boolean; actions?: JSX.Element; children?: JSX.Element }) {
  return <Sheet open={props.open} accessibilityLabel={props.title}
    closeOnEscape={!props.locked} closeOnBackdropPress={!props.locked} closeOnSwipe={!props.locked}
    onOpenChange={({ open }) => { if (!open) props.onClose(); }}
    backdropClass="bg-overlay" popupClass="max-h-[92%] gap-4 rounded-t-(--radius-dialog) bg-surface px-5 pt-2"
    popupStyle={{ paddingBottom: safeArea().bottom + 16 }}>
    <View class="h-1.5 w-9 self-center rounded-full bg-border" accessible={false} />
    <View class="flex-row min-h-11 items-center justify-between gap-3">
      <Text class="min-w-0 flex-1 text-lg font-semibold text-popover-foreground" role="header">{props.title}</Text>
      {props.actions}
    </View>
    {props.children}
  </Sheet>;
}

export function ProgressBar(props: { label: string; percent?: number | null; tone?: Tone }) {
  const color = () => props.tone === "warning" ? "bg-warning" : props.tone === "destructive" ? "bg-destructive" : "bg-primary";
  return <Progress accessibilityLabel={props.label} value={props.percent ?? undefined} indeterminate={props.percent == null}
    class="shrink-0 gap-1" trackClass="h-2 overflow-hidden rounded-full bg-border"
    indicatorClass={`h-full rounded-full ${color()} ${props.percent == null ? "w-1/4" : ""}`}>
    <Copy small text={props.label} />
  </Progress>;
}

/** 分组列表中打开下一层内容的一行，整行可按，尾部显示箭头。 */
export function NavigationRow(props: { label: string; hint?: string; onPress: () => void; separated?: boolean; disabled?: boolean }) {
  return <View class={props.separated ? "border-t border-border" : ""}>
    <Button class={`${mobile ? "min-h-12" : "min-h-11"} flex-row items-center justify-between gap-4 border border-transparent px-4 py-2 hover:bg-muted ${press}`}
      accessibilityLabel={props.hint ? `${props.label} · ${props.hint}` : props.label} disabled={props.disabled} onPress={props.onPress}>
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class={`${controlText} text-foreground`}>{props.label}</Text>
        <If when={props.hint}>{hint => <Copy small text={hint()} />}</If>
      </View>
      <View class="shrink-0 rotate-180"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
    </Button>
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

export function DateChoice(props: {
  label: string; ariaLabel: string; value: string; onChange: (date: string) => void; disabled?: boolean;
  before?: string; after?: string; previousMonthLabel: string; nextMonthLabel: string;
}) {
  const open = signal(false);
  // 日志页签隐藏后仍然挂载，禁用时也需要收掉原生日历浮层。
  effect(() => { if (props.disabled) open.set(false); });

  return <View class="min-w-0 flex-1 gap-1">
    <Text class="text-xs font-semibold text-muted-foreground">{props.label}</Text>
    <DatePicker class="relative w-full disabled:opacity-45" value={props.value || null}
      open={open()} onOpenChange={({ open: next }) => open.set(next)}
      disabled={props.disabled} accessibilityLabel={`${props.ariaLabel}: ${props.value || "--"}`}
      dateFormat="%Y-%m-%d" align="start" offset={6}
      disabledMatcher={{ before: props.before, after: props.after }}
      previousAccessibilityLabel={props.previousMonthLabel} nextAccessibilityLabel={props.nextMonthLabel}
      backdropClass={mobile ? "bg-overlay" : undefined}
      popupClass={`rounded-(--radius-card) border border-border ${popupBackground} p-3 shadow-md`} popupStyle={floatingSurfaceStyle}
      headerClass="flex-row items-center gap-2 justify-between" rowClass="flex-row gap-1"
      monthClass="gap-1" itemClass={`${mobile ? "h-10 min-w-10" : "h-8 min-w-8"} rounded-(--radius) border border-transparent text-xs text-foreground tabular-nums hover:bg-muted selected:bg-primary selected:text-primary-foreground disabled:opacity-45 focus-visible:border-ring`}
      trigger={<View class={`${controlHeight} w-full flex-row items-center justify-between gap-2 rounded-(--radius-field) border border-input bg-action-surface px-2 hover:bg-muted focus-visible:border-ring active:opacity-75`}>
        <Text class={`${controlText} tabular-nums text-foreground`}>{props.value || "--"}</Text>
        <View class="shrink-0 -rotate-90"><AppIcon name="chevron-left" size={14} tone="muted" /></View>
      </View>}
      onChange={({ value }) => { if (!Array.isArray(value)) props.onChange(value ?? ""); }} />
  </View>;
}
